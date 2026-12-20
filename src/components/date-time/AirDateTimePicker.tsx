import "../ju/JuInput.css";
import "./date-time.css";
import { useEffect, useId, useMemo, useRef, useState, type FocusEvent } from "react";
import { registerPicker, restoringPickerFocus, showPicker } from "./picker-dismissal";
import { beginFieldEdit, endFieldEdit } from "../../hooks/useDraftField";
import AirDatepicker, { type AirDatepickerOptions } from "air-datepicker";
import { CalendarDays, Clock3, X } from "lucide-react";
import {
    carrierToWallFields,
    compareModeValues,
    contextInstant,
    dateTimeCarrierToInstant,
    fieldsToValue,
    instantToCarrier,
    normalizeValue,
    validateTimeContext,
    valueToCarrier,
    wallFieldsToCarrier,
    DateTimeValueError,
    type WallFields,
} from "./temporal-adapter";
import { parsePickerInput } from "./direct-input";
import { localeText } from "./locale";
import { resolvePickerFormat } from "./picker-format";
import { createPopupPositionController } from "./popup-animation";
import { JuMessageIcon } from "../ju/JuMessageIcon";
import { validationMessages } from "../ju/validation";
import type {
    DatePickerProps,
    DateTimePickerProps,
    Disambiguation,
    HourCycle,
    PickerCommonProps,
    PickerMode,
    TimePickerProps,
} from "./types";

export interface AirPickerProps extends PickerCommonProps {
    mode: PickerMode;
    value?: string | null;
    defaultValue?: string | null;
    min?: string;
    max?: string;
    onChange?: (value: string | null) => void;
    onBlur?: (value: string | null) => void;
    dateFormat?: string;
    timeFormat?: string;
    hourCycle?: HourCycle;
    minuteStep?: number;
    disambiguation?: Disambiguation;
}

const defaultDisambiguation: Disambiguation = "reject";

function nowDefault(mode: PickerMode, props: AirPickerProps): string | null {
    if (mode === "date") return null;
    const instant = contextInstant(props);
    if (mode === "datetime") return instant.toString();
    const zoned = instant.toZonedDateTimeISO(props.timeZone);
    return `${String(zoned.hour).padStart(2, "0")}:${String(zoned.minute).padStart(2, "0")}`;
}

function toWallValue(fields: WallFields, props: AirPickerProps): string {
    if (props.mode !== "datetime") return fieldsToValue(fields, props.mode);
    return dateTimeCarrierToInstant(fieldsToCarrier(fields), props.timeZone, props.disambiguation ?? defaultDisambiguation);
}

function fieldsToCarrier(fields: WallFields) {
    // This Date is only a wall-field carrier for Air Datepicker, never a business instant.
    return wallFieldsToCarrier(fields);
}

function getBounds(props: AirPickerProps) {
    const min = props.min ? normalizeValue(props.min, props.mode, props) : null;
    const max = props.max ? normalizeValue(props.max, props.mode, props) : null;
    if (min && max && compareModeValues(min, max, props.mode) > 0) {
        throw new DateTimeValueError("min-max", localeText(props.locale).minMax);
    }
    return { min, max };
}

function isInBounds(value: string, props: AirPickerProps, bounds: ReturnType<typeof getBounds>) {
    if (bounds.min && compareModeValues(value, bounds.min, props.mode) < 0) return false;
    if (bounds.max && compareModeValues(value, bounds.max, props.mode) > 0) return false;
    return true;
}

function toCarrier(value: string | null, props: AirPickerProps): Date | undefined {
    if (!value) return undefined;
    return valueToCarrier(value, props.mode, props);
}

function toNowCarrier(props: AirPickerProps): Date {
    return instantToCarrier(contextInstant(props).toString(), props.timeZone);
}

function makePickerOptions(
    props: AirPickerProps,
    formats: ReturnType<typeof resolvePickerFormat>,
    selectedValue: string | null,
    pickerClass: string,
    position: ReturnType<typeof createPopupPositionController> | null,
    onSelect: (date: Date | Date[]) => void,
): AirDatepickerOptions<HTMLInputElement> {
    const bounds = getBounds(props);
    const selected = toCarrier(selectedValue, props);
    const todayCarrier = toNowCarrier(props);
    return {
        classes: pickerClass,
        container: document.body,
        locale: formats.air,
        startDate: selected ?? todayCarrier,
        selectedDates: selected ? [selected] : false,
        dateFormat: formats.dateFormat,
        timepicker: props.mode !== "date",
        onlyTimepicker: props.mode === "time",
        timeFormat: formats.timeFormat,
        dateTimeSeparator: formats.dateTimeSeparator,
        minDate: bounds.min ? toCarrier(bounds.min, props) : false,
        maxDate: bounds.max ? toCarrier(bounds.max, props) : false,
        minHours: 0,
        maxHours: 23,
        minMinutes: 0,
        maxMinutes: 59,
        minutesStep: props.minuteStep ?? 1,
        showEvent: "juju-picker-open",
        keyboardNav: true,
        fixedHeight: true,
        toggleSelected: false,
        position: position?.position,
        onRenderCell: ({ date, cellType }) => {
            if (cellType === "year") return { attrs: { "data-juju-year": date.getFullYear() } };
            if (cellType === "month") return { attrs: { "data-juju-year": date.getFullYear(), "data-juju-month": date.getMonth() + 1 } };
            if (cellType !== "day") return;
            const today = validateTimeContext(props);
            if (date.getFullYear() === today.year && date.getMonth() + 1 === today.month && date.getDate() === today.day) {
                return { classes: "-juju-business-today-" };
            }
        },
        onSelect: ({ date }) => onSelect(date),
    };
}

export function AirDateTimePicker(props: AirPickerProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const pickerRef = useRef<AirDatepicker<HTMLInputElement> | null>(null);
    const positionRef = useRef<ReturnType<typeof createPopupPositionController> | null>(null);
    const skipInitialSync = useRef(false);
    const latestProps = useRef(props);
    const directInputRef = useRef(false);
    const baseline = useRef<string | null>(null);
    const dismiss = useRef<(() => void) | undefined>(undefined);
    const userCommitRef = useRef<{ value: string | null } | null>(null);
    const timeSelectedRef = useRef(false);
    const timeReferenceRef = useRef<{ hour: number; minute: number } | null>(null);
    const seedTimeRef = useRef<(() => void) | null>(null);
    const [internalValue, setInternalValue] = useState<string | null | undefined>(undefined);
    const controlled = props.value !== undefined;
    const defaultValue = props.defaultValue !== undefined
        ? props.defaultValue
        : (() => {
            try {
                return nowDefault(props.mode, props);
            } catch {
                return null;
            }
        })();
    const value = controlled ? props.value ?? null : internalValue !== undefined ? internalValue : defaultValue;
    const [validationMessage, setValidationMessage] = useState("");
    const lastCommittedValue = useRef<string | null>(value ?? null);
    const generatedInputId = useId();
    const inputId = props.id ?? generatedInputId;
    const pickerClass = `juju-air-date-picker juju-air-picker-${inputId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

    useEffect(() => {
        latestProps.current = props;
    }, [props]);

    const contextState = useMemo(() => {
        try {
            validateTimeContext(props);
            const formats = resolvePickerFormat({
                mode: props.mode,
                locale: props.locale,
                hourCycle: props.hourCycle,
                format: props.format,
                dateFormat: props.dateFormat,
                timeFormat: props.timeFormat,
            });
            getBounds(props);
            return { formats, error: "" };
        } catch (error) {
            return { formats: null, error: error instanceof Error ? error.message : String(error) };
        }
    }, [props]);

    const selectionState = useMemo(() => {
        try {
            if (value === null || value === "") return { value: null, error: "" };
            const normalized = normalizeValue(value, props.mode, props);
            if (!isInBounds(normalized, props, getBounds(props))) {
                throw new DateTimeValueError("outside-range", localeText(props.locale).range);
            }
            return { value: normalized, error: "" };
        } catch (error) {
            return { value: null, error: error instanceof Error ? error.message : String(error) };
        }
    }, [value, props]);

    const reportError = (message: string) => {
        setValidationMessage(message);
        latestProps.current.onValidationError?.(message || null);
    };

    const commit = (rawValue: string | null) => {
        const current = latestProps.current;
        try {
            const next = rawValue === null || rawValue === "" ? null : normalizeValue(rawValue, current.mode, current);
            if (next && !isInBounds(next, current, getBounds(current))) {
                throw new DateTimeValueError("outside-range", localeText(current.locale).range);
            }
            reportError("");
            if (!controlled) setInternalValue(next);
            lastCommittedValue.current = next;
            timeSelectedRef.current = next !== null;
            if (current.mode === "time" && next) {
                const [hour, minute] = next.split(":").map(Number);
                timeReferenceRef.current = { hour, minute };
            }
            pickerRef.current?.$datepicker.classList.toggle("-juju-time-empty-", current.mode === "time" && next === null);
            userCommitRef.current = { value: next };
            if (next !== value) current.onChange?.(next);
            return next;
        } catch (error) {
            reportError(error instanceof Error ? error.message : localeText(current.locale).invalid);
            return null;
        }
    };

    const onAirSelect = (date: Date | Date[]) => {
        if (directInputRef.current) return;
        const selected = Array.isArray(date) ? date[0] : date;
        if (!selected) {
            if (latestProps.current.clearable !== false && !latestProps.current.required) {
                commit(null);
                latestProps.current.onBlur?.(null);
            }
            return;
        }
        const current = latestProps.current;
        const restoreSelection = () => {
            const picker = pickerRef.current;
            if (!picker) return;
            const previous = toCarrier(lastCommittedValue.current, current);
            if (previous) void picker.selectDate(previous, { silent: true, updateTime: true });
            else picker.clear({ silent: true });
        };
        try {
            const output = toWallValue(carrierToWallFields(selected), current);
            if (commit(output) === null) restoreSelection();
        } catch (error) {
            reportError(error instanceof Error ? error.message : localeText(current.locale).invalid);
            restoreSelection();
        }
    };

    const processTypedValue = (input: HTMLInputElement, current: AirPickerProps, inputFormat: string): string | null | undefined => {
        const text = input.value.trim();
        if (!text) {
            if (current.required) {
                const previous = lastCommittedValue.current;
                try {
                    const carrier = toCarrier(previous, current);
                    if (carrier && previous) {
                        void pickerRef.current?.selectDate(carrier, { silent: true, updateTime: true });
                        reportError("");
                        return previous;
                    }
                } catch {
                    // An invalid previously controlled value cannot be restored.
                }
                reportError(localeText(current.locale).required);
                return undefined;
            }
            return commit(null);
        }
        try {
            const fields = parsePickerInput(text, inputFormat, current.mode, current.locale);
            const result = toWallValue(fields, current);
            if (!isInBounds(result, current, getBounds(current))) {
                throw new DateTimeValueError("outside-range", localeText(current.locale).range);
            }
            reportError("");
            const carrier = toCarrier(result, current);
            if (carrier) void pickerRef.current?.selectDate(carrier, { silent: true, updateTime: true });
            return commit(result);
        } catch (error) {
            reportError(error instanceof Error ? error.message : localeText(current.locale).invalid);
            return undefined;
        }
    };

    const getOptions = (current: AirPickerProps, selectedValue: string | null) => {
        const formats = resolvePickerFormat({
            mode: current.mode,
            locale: current.locale,
            hourCycle: current.hourCycle,
            format: current.format,
            dateFormat: current.dateFormat,
            timeFormat: current.timeFormat,
        });
        return {
            ...makePickerOptions(current, formats, selectedValue, pickerClass, positionRef.current, onAirSelect),
            onHide: (complete: boolean) => { if (!complete) dismiss.current?.(); },
            onShow: (complete: boolean) => {
                if (complete) return;
                const picker = pickerRef.current;
                if (!picker) return;
                dismiss.current?.();
                dismiss.current = registerPicker(picker);
                if (latestProps.current.mode === "time") return;
                const options = latestProps.current;
                let target = toNowCarrier(options);
                try {
                    const selected = lastCommittedValue.current;
                    if (selected && isInBounds(normalizeValue(selected, options.mode, options), options, getBounds(options))) {
                        target = toCarrier(selected, options) ?? target;
                    }
                } catch {
                    // Invalid values fall back to the current date.
                }
                picker.setCurrentView("days");
                picker.setViewDate(target);
            },
            onChangeView: (view: "days" | "months" | "years") => {
                if (latestProps.current.mode === "datetime") {
                    pickerRef.current?.$datepicker.classList.toggle("-juju-browsing-period-", view !== "days");
                }
            },
            // Keep interactive date/time popups inside an enclosing modal's
            // focus and pointer boundary instead of placing them behind it.
            container: inputRef.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body,
        };
    };

    useEffect(() => {
        const input = inputRef.current;
        const current = latestProps.current;
        if (!input || contextState.error) return;
        positionRef.current = createPopupPositionController(current.placement ?? "bottom-start");
        const picker = new AirDatepicker(input, getOptions(current, selectionState.value));
        pickerRef.current = picker;
        timeSelectedRef.current = selectionState.value !== null;
        picker.$datepicker.classList.toggle("-juju-time-empty-", current.mode === "time" && !timeSelectedRef.current);
        skipInitialSync.current = true;
        if (selectionState.error && value) input.value = value;
        const seedTimeReference = () => {
            if (current.mode !== "time") return;
            const options = latestProps.current;
            const now = validateTimeContext(options);
            const ref = timeReferenceRef.current ?? { hour: now.hour, minute: now.minute };
            const minuteStep = Math.max(1, options.minuteStep ?? 1);
            let total = ref.hour * 60 + Math.floor(ref.minute / minuteStep) * minuteStep;
            const bounds = getBounds(options);
            const toMinutes = (text: string) => {
                const [hours, minutes] = text.split(":").map(Number);
                return hours * 60 + minutes;
            };
            if (bounds.min) total = Math.max(total, toMinutes(bounds.min));
            if (bounds.max) total = Math.min(total, toMinutes(bounds.max));
            const reference = `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
            timeReferenceRef.current = { hour: Math.floor(total / 60), minute: total % 60 };
            const carrier = toCarrier(reference, options);
            if (carrier) {
                picker.clear({ silent: true });
                // The first selection establishes lastSelectedDate, which Air Datepicker
                // uses to compute minute limits for the min/max boundary hours.
                void picker.selectDate(carrier, { silent: true, updateTime: true });
                const finalCarrier = toCarrier(reference, options);
                if (!finalCarrier) return;
                void picker.selectDate(finalCarrier, { silent: true, updateTime: true }).then(() => {
                    if (!picker.isDestroyed && !timeSelectedRef.current) input.value = "";
                });
                input.value = "";
            }
        };
        seedTimeRef.current = seedTimeReference;
        if (current.mode === "time" && !timeSelectedRef.current && !selectionState.error) seedTimeReference();

        const keepInputFocusedWhilePointerSelecting = (event: MouseEvent) => {
            const target = event.target;
            if (!(target instanceof Node) || !picker.$datepicker.contains(target)) return;
            // Set Air Datepicker's focus guard before the browser's default mousedown focus transfer.
            (picker as unknown as { inFocus: boolean }).inFocus = true;
            if (!(target instanceof Element) || !target.closest('input[type=range], [data-juju-time-toggle]')) event.preventDefault();
        };
        document.addEventListener("mousedown", keepInputFocusedWhilePointerSelecting, true);
        const onPopupFocusOut = () => {
            window.setTimeout(() => {
                if (picker.isDestroyed || !picker.visible) return;
                const active = document.activeElement;
                if (active === input || (active && picker.$datepicker.contains(active))) return;
                picker.hide();
                latestProps.current.onBlur?.(lastCommittedValue.current);
            }, 0);
        };
        picker.$datepicker.addEventListener("focusout", onPopupFocusOut);

        const timeDisplay = () => current.mode === "time" ? picker.$datepicker.querySelector<HTMLElement>(".air-datepicker-time--current") : null;
        const updateTimeDisplay = () => {
            const display = timeDisplay();
            if (!display) return;
            const isChinese = latestProps.current.locale === "zh-CN";
            display.setAttribute("aria-label", isChinese ? (timeSelectedRef.current ? "已选时间" : "未选择时间") : (timeSelectedRef.current ? "Selected time" : "No time selected"));
        };
        updateTimeDisplay();
        const onTimeDomChange = () => {
            updateTimeDisplay();
        };
        const timeObserver = current.mode === "time" ? new MutationObserver(onTimeDomChange) : null;
        timeObserver?.observe(picker.$datepicker, { childList: true, subtree: true });
        const syncTimeHourBounds = (event: Event) => {
            if (!(event.target instanceof HTMLInputElement) || event.target.name !== "hours") return;
            const minutes = picker.$datepicker.querySelector<HTMLInputElement>('input[name="minutes"]');
            if (!minutes) return;
            const options = latestProps.current;
            const bounds = getBounds(options);
            const toMinutes = (value: string) => {
                const [hour, minute] = value.split(":").map(Number);
                return hour * 60 + minute;
            };
            let total = Number(event.target.value) * 60 + Number(minutes.value);
            if (bounds.min) total = Math.max(total, toMinutes(bounds.min));
            if (bounds.max) total = Math.min(total, toMinutes(bounds.max));
            const value = `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
            const carrier = toCarrier(value, options);
            // Refresh Air Datepicker's minute bounds before its own input
            // handler commits the new hour, without emitting a second change.
            if (carrier) void picker.selectDate(carrier, { silent: true, updateTime: true });
        };
        if (current.mode === "time") picker.$datepicker.addEventListener("input", syncTimeHourBounds, true);
        const selectSliderPosition = (event: Event) => {
            if (timeSelectedRef.current || !(event.target instanceof HTMLInputElement) || event.target.type !== "range" || latestProps.current.disabled || latestProps.current.readOnly) return;
            window.setTimeout(() => {
                if (picker.isDestroyed || timeSelectedRef.current) return;
                const hours = picker.$datepicker.querySelector<HTMLInputElement>('input[name="hours"]');
                const minutes = picker.$datepicker.querySelector<HTMLInputElement>('input[name="minutes"]');
                if (!hours || !minutes) return;
                const fields = carrierToWallFields(toNowCarrier(latestProps.current));
                fields.hour = Number(hours.value);
                fields.minute = Number(minutes.value);
                fields.second = 0;
                const result = fieldsToValue(fields, "time");
                if (!isInBounds(result, latestProps.current, getBounds(latestProps.current))) return;
                // Time bounds use the fixed date from timeToCarrier; the actual
                // current date would make Air Datepicker drop those bounds.
                const carrier = toCarrier(result, latestProps.current);
                if (carrier) void picker.selectDate(carrier, { updateTime: true });
            }, 0);
        };
        if (current.mode === "time") {
            picker.$datepicker.addEventListener("pointerup", selectSliderPosition);
            picker.$datepicker.addEventListener("keyup", selectSliderPosition);
        }

        return () => {
            document.removeEventListener("mousedown", keepInputFocusedWhilePointerSelecting, true);
            picker.$datepicker.removeEventListener("focusout", onPopupFocusOut);
            dismiss.current?.();
            timeObserver?.disconnect();
            picker.$datepicker.removeEventListener("input", syncTimeHourBounds, true);
            picker.$datepicker.removeEventListener("pointerup", selectSliderPosition);
            picker.$datepicker.removeEventListener("keyup", selectSliderPosition);
            positionRef.current?.dispose();
            positionRef.current = null;
            picker.destroy();
            pickerRef.current = null;
            seedTimeRef.current = null;
        };
        // One Air Datepicker instance per input; callbacks read latestProps.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.mode, props.placement, contextState.error]);

    useEffect(() => {
        const picker = pickerRef.current;
        const current = latestProps.current;
        if (!picker || contextState.error) return;
        timeSelectedRef.current = selectionState.value !== null;
        picker.$datepicker.classList.toggle("-juju-time-empty-", current.mode === "time" && !timeSelectedRef.current);
        const display = current.mode === "time" ? picker.$datepicker.querySelector<HTMLElement>(".air-datepicker-time--current") : null;
        if (display) {
            display.setAttribute("aria-label", current.locale === "zh-CN" ? (timeSelectedRef.current ? "已选时间" : "未选择时间") : (timeSelectedRef.current ? "Selected time" : "No time selected"));
        }
        if (skipInitialSync.current) {
            skipInitialSync.current = false;
            return;
        }
        if (userCommitRef.current && userCommitRef.current.value === selectionState.value) {
            userCommitRef.current = null;
            lastCommittedValue.current = selectionState.value;
            return;
        }
        picker.update(getOptions(current, selectionState.value), { silent: true });
        if (selectionState.value) {
            const carrier = toCarrier(selectionState.value, current);
            if (carrier) void picker.selectDate(carrier, { silent: true, updateTime: true });
        } else {
            picker.clear({ silent: true });
            if (current.mode === "time" && !selectionState.error) seedTimeRef.current?.();
        }
        if (selectionState.error && value) picker.$el.value = value;
        lastCommittedValue.current = selectionState.value;
        if (props.disabled && picker.visible) picker.hide();
        // External value/now/zone/locale/limit updates are silent.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contextState.error, selectionState.value, selectionState.error, value, props.now, props.timeZone, props.locale, props.min, props.max, props.format, props.dateFormat, props.timeFormat, props.hourCycle, props.minuteStep, props.clearable, props.required, props.disabled, props.disambiguation]);

    if (contextState.error) {
        return (
            <div className="ju-field">
                {props.label && <span className={`ju-field-label${props.labelHidden ? " sr-only" : ""}`}>{props.label}</span>}
                <span className="ju-field-message is-error" role="alert">{contextState.error}</span>
            </div>
        );
    }

    const formats = resolvePickerFormat({
        mode: props.mode,
        locale: props.locale,
        hourCycle: props.hourCycle,
        format: props.format,
        dateFormat: props.dateFormat,
        timeFormat: props.timeFormat,
    });
    const actualValue = value ?? "";
    const currentError = validationMessage || selectionState.error;
    const messages = validationMessages({ error: currentError, info: props.hint });
    const isReadOnly = props.readOnly && !props.disabled;
    const inputClass = [
        "ju-input",
        "ju-air-picker-input",
        currentError ? "ju-air-picker-error-input" : null,
        isReadOnly ? "ju-field-readonly-control" : null,
    ].filter(Boolean).join(" ");
    const nativeFormat = props.mode === "date"
        ? formats.dateFormat
        : props.mode === "time"
          ? formats.timeFormat
          : `${formats.dateFormat}${formats.dateTimeSeparator}${formats.timeFormat}`;

    return (
        <div className={`ju-field ju-air-picker-field${props.className ? ` ${props.className}` : ""}`}>
            {(props.label || messages.length > 0) && <div className="ju-field-heading">
                {props.label && <label htmlFor={inputId} className={`ju-field-label${props.labelHidden ? " sr-only" : ""}`}>{props.label}</label>}
                <JuMessageIcon fieldId={inputId} messages={messages} hiddenLabel={props.labelHidden || !props.label} />
                {isReadOnly && props.label && !props.labelHidden && <span className="ju-field-readonly-label" aria-hidden="true">只读</span>}
            </div>}
            <span className="ju-air-picker-control">
                <input
                    aria-describedby={messages.length ? `${inputId}-validation` : undefined}
                    aria-invalid={currentError ? "true" : undefined}
                    aria-label={props.label}
                    autoComplete="off"
                    className={inputClass}
                    defaultValue={selectionState.error ? actualValue : ""}
                    disabled={props.disabled}
                    id={inputId}
                    onFocus={(event) => {
                        if (latestProps.current.readOnly || latestProps.current.disabled) return;
                        const picker = pickerRef.current;
                        if (!restoringPickerFocus(event.currentTarget) && !picker?.$datepicker.contains(event.relatedTarget)) {
                            baseline.current = lastCommittedValue.current;
                        }
                        if (latestProps.current.onBlur) beginFieldEdit(event.currentTarget, () => {
                            directInputRef.current = false;
                            if (baseline.current !== lastCommittedValue.current) commit(baseline.current);
                        });
                        showPicker(picker);
                    }}
                    onClick={() => { if (!props.readOnly) showPicker(pickerRef.current); }}
                    onBlur={(event: FocusEvent<HTMLInputElement>) => {
                        if (!endFieldEdit(event.currentTarget) || restoringPickerFocus(event.currentTarget)) return;
                        const current = latestProps.current;
                        if (directInputRef.current && !current.readOnly) {
                            const typedValue = processTypedValue(event.currentTarget, current, nativeFormat);
                            directInputRef.current = false;
                            if (typedValue !== undefined) current.onBlur?.(typedValue);
                            return;
                        }
                        const blurredValue = lastCommittedValue.current;
                        directInputRef.current = false;
                        window.setTimeout(() => {
                            const picker = pickerRef.current;
                            if (document.activeElement === inputRef.current || (picker?.visible && picker.$datepicker.contains(document.activeElement))) return;
                            latestProps.current.onBlur?.(blurredValue);
                        }, 0);
                    }}
                    onInput={() => {
                        if (props.readOnly || props.disabled) return;
                        directInputRef.current = true;
                        if (validationMessage) reportError("");
                    }}
                    placeholder={props.placeholder ?? (props.locale.toLowerCase().startsWith("zh")
                        ? props.mode === "date" ? "请选择日期" : props.mode === "time" ? "请选择时间" : "请选择日期和时间"
                        : props.mode === "date" ? "Select a date" : props.mode === "time" ? "Select a time" : "Select date and time")}
                    readOnly
                    ref={inputRef}
                    required={props.required}
                    type="text"
                />
                <span aria-hidden="true" className="ju-air-picker-icon">
                    {props.mode === "time" ? <Clock3 size={16} /> : <CalendarDays size={16} />}
                </span>
                {actualValue && !props.disabled && !props.readOnly && !props.required && props.clearable !== false && (
                    <button type="button" className="ju-air-picker-clear" aria-label={props.locale.startsWith("zh") ? "清空" + (props.label ?? "日期时间") : `Clear ${props.label ?? "date and time"}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                            directInputRef.current = false;
                            if (props.mode === "time") {
                                const hours = pickerRef.current?.$datepicker.querySelector<HTMLInputElement>('input[name="hours"]');
                                const minutes = pickerRef.current?.$datepicker.querySelector<HTMLInputElement>('input[name="minutes"]');
                                if (hours && minutes) timeReferenceRef.current = { hour: Number(hours.value), minute: Number(minutes.value) };
                            }
                            pickerRef.current?.clear({ silent: true });
                            if (inputRef.current) inputRef.current.value = "";
                            commit(null);
                            baseline.current = null;
                            if (props.mode === "time") seedTimeRef.current?.();
                            latestProps.current.onBlur?.(null);
                        }}><X size={14} aria-hidden="true" /></button>
                )}
            </span>
            {!currentError && props.required && !actualValue && <span className="ju-air-picker-required sr-only">{localeText(props.locale).required}</span>}
        </div>
    );
}

export function DatePicker(props: DatePickerProps) {
    return <AirDateTimePicker {...props} mode="date" />;
}

export function TimePicker(props: TimePickerProps) {
    return <AirDateTimePicker {...props} mode="time" />;
}

export function DateTimePicker(props: DateTimePickerProps) {
    return <AirDateTimePicker {...props} mode="datetime" />;
}
