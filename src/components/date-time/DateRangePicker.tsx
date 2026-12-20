import "../ju/JuInput.css";
import "./date-time.css";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { registerPicker, showPicker } from "./picker-dismissal";
import AirDatepicker from "air-datepicker";
import { CalendarDays, X } from "lucide-react";
import { Temporal } from "@js-temporal/polyfill";
import { dateToCarrier, carrierToWallFields, fieldsToValue, normalizeValue, validateTimeContext } from "./temporal-adapter";
import { resolvePickerFormat } from "./picker-format";
import { createPopupPositionController } from "./popup-animation";
import type { PickerCommonProps } from "./types";
import { JuMessageIcon } from "../ju/JuMessageIcon";
import { validationMessages } from "../ju/validation";
import { dateRangePresets, matchingDateRangePreset, presetDateRange } from "./date-range-presets";

export interface DateRange { start: string | null; endExclusive: string | null }
const shiftDay = (date: string, days: number) => Temporal.PlainDate.from(date).add({ days }).toString();
const closedEnd = (value: DateRange) => value.endExclusive ? shiftDay(value.endExclusive, -1) : null;
export interface DateRangePickerProps extends PickerCommonProps {
    value?: DateRange;
    onChange?: (value: DateRange) => void;
    disabledDates?: string[];
    min?: string;
    max?: string;
    /** Enables the optional preset sidebar for the preset range picker. */
    presetPanelLabel?: string;
}

function validateDateRange(value: DateRange, props: DateRangePickerProps): string | null {
    try {
        validateTimeContext(props);
        const start = value.start ? normalizeValue(value.start, "date", props) : null;
        const exclusive = value.endExclusive ? normalizeValue(value.endExclusive, "date", props) : null;
        if (!!start !== !!exclusive) return "请选择完整的日期范围。";
        if (start && exclusive && start >= exclusive) return "开始日期不能晚于结束日期。";
        const end = exclusive ? shiftDay(exclusive, -1) : null;
        if (props.min && props.max && props.min > props.max) return "最小日期不能晚于最大日期。";
        if ([start, end].some((date) => date && ((props.min && date < props.min) || (props.max && date > props.max)))) return "所选日期不在允许范围内。";
        if (props.disabledDates?.some((date) => (start && date === start) || (end && date === end) || (start && end && date >= start && date <= end))) return "所选范围包含不可选择的日期。";
        return null;
    } catch {
        return "日期或时间格式无效。";
    }
}

export function DateRangePicker(props: DateRangePickerProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const pickerRef = useRef<AirDatepicker<HTMLInputElement> | null>(null);
    const latest = useRef(props);
    useEffect(() => { latest.current = props; }, [props]);
    const userCommit = useRef(false);
    const [internal, setInternal] = useState<DateRange>({ start: null, endExclusive: null });
    const pending = useRef<string | null>(null);
    const syncing = useRef(false);
    const [error, setError] = useState("");
    const [displayDates, setDisplayDates] = useState<string[]>([]);
    const [draftDate, setDraftDate] = useState<string | null>(null);
    const [presetContainer] = useState(() => {
        const element = document.createElement("div");
        element.className = "ju-date-range-presets";
        return element;
    });
    const id = useId();
    const value = props.value ?? internal;
    const latestValue = useRef(value);
    useEffect(() => { latestValue.current = value; }, [value]);
    const formats = resolvePickerFormat({ mode: "date", locale: props.locale, format: props.format });
    const valueError = validateDateRange(value, props);
    const format = formats.dateFormat;
    const showRange = (picker: AirDatepicker<HTMLInputElement>, range: DateRange) => {
        const dates = [range.start, closedEnd(range)].filter((date): date is string => !!date);
        const formatted = dates.length === 2 ? dates.map((date) => picker.formatDate(dateToCarrier(date), format)) : [];
        if (inputRef.current) inputRef.current.value = formatted.join(" → ");
        setDisplayDates(formatted);
    };
    const commit = (next: DateRange) => {
        const message = validateDateRange(next, latest.current);
        setError(message ?? "");
        latest.current.onValidationError?.(message);
        if (message) return false;
        userCommit.current = true;
        if (!latest.current.value) setInternal(next);
        latest.current.onChange?.(next);
        return true;
    };

    useEffect(() => {
        const input = inputRef.current;
        if (!input) return;
        const position = createPopupPositionController(latest.current.placement ?? "bottom-start");
        const getDate = (date: Date) => fieldsToValue(carrierToWallFields(date), "date");
        const sync = (range: DateRange) => {
            syncing.current = true;
            picker.clear({ silent: true });
            const end = closedEnd(range);
            const dates = [range.start, end].filter((date): date is string => !!date);
            if (dates.length) void picker.selectDate(dates.map(dateToCarrier), { silent: true });
            showRange(picker, range);
            syncing.current = false;
        };
        let dismiss: (() => void) | undefined;
        const picker = new AirDatepicker(input, {
            classes: `juju-air-date-picker juju-air-picker-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`,
            container: document.body,
            locale: formats.air,
            showEvent: "juju-picker-open",
            dateFormat: format,
            range: true,
            fixedHeight: true,
            multipleDatesSeparator: " → ",
            toggleSelected: false,
            dynamicRange: false,
            selectedDates: valueError ? false : [value.start, closedEnd(value)].filter((date): date is string => !!date).map(dateToCarrier),
            startDate: !valueError && value.start ? dateToCarrier(value.start) : dateToCarrier(fieldsToValue(validateTimeContext(props), "date")),
            minDate: props.min ? dateToCarrier(props.min) : false,
            maxDate: props.max ? dateToCarrier(props.max) : false,
            position: position.position,
            onRenderCell: ({ date, cellType }) => {
                if (cellType !== "day") return undefined;
                const day = getDate(date);
                const today = day === fieldsToValue(validateTimeContext(latest.current), "date");
                return { disabled: !!latest.current.disabledDates?.includes(day), classes: today ? "-juju-business-today-" : "", attrs: { "data-juju-date": day } };
            },
            onBeforeSelect: ({ date, datepicker }) => {
                if (syncing.current) return true;
                if (latest.current.readOnly || latest.current.disabled) return false;
                const day = getDate(date);
                if (!pending.current) {
                    pending.current = day;
                    syncing.current = true;
                    datepicker.clear({ silent: true });
                    void datepicker.selectDate(date, { silent: true });
                    input.value = datepicker.formatDate(date, format);
                    setDisplayDates([]);
                    setDraftDate(day);
                    syncing.current = false;
                } else {
                    const dates = [pending.current, day].sort();
                    const next = { start: dates[0], endExclusive: shiftDay(dates[1], 1) };
                    if (commit(next)) {
                        pending.current = null;
                        setDraftDate(null);
                        sync(next);
                    }
                }
                return false;
            },
            onFocus: ({ date, datepicker }) => {
                const dates = [pending.current, getDate(date)].filter(Boolean).sort() as string[];
                datepicker.$datepicker.classList.toggle("-disabled-range-", dates.length === 2 && !!validateDateRange({ start: dates[0], endExclusive: shiftDay(dates[1], 1) }, latest.current));
            },
            onHide: (complete) => {
                if (complete) return;
                dismiss?.();
                pending.current = null;
                setDraftDate(null);
                sync(latestValue.current);
            },
            onShow: (complete) => {
                if (complete) return;
                dismiss?.();
                dismiss = registerPicker(picker);
                if (latest.current.presetPanelLabel) picker.$datepicker.appendChild(presetContainer);
                const current = latestValue.current;
                pending.current = null;
                setDraftDate(null);
                picker.setFocusDate(false);
                picker.setCurrentView("days");
                picker.$datepicker.classList.remove("-disabled-range-");
                if (!validateDateRange(current, latest.current)) {
                    sync(current);
                }
                const start = current.start && !validateDateRange(current, latest.current) ? current.start : fieldsToValue(validateTimeContext(latest.current), "date");
                picker.setViewDate(dateToCarrier(start));
            },
        });
        pickerRef.current = picker;
        if (!valueError) sync(value);
        if (props.presetPanelLabel) {
            picker.$datepicker.classList.add("-juju-preset-range-");
        }
        const keepFocus = (event: MouseEvent) => {
            if (event.target instanceof Node && picker.$datepicker.contains(event.target)) {
                (picker as unknown as { inFocus: boolean }).inFocus = true;
                event.preventDefault();
            }
        };
        document.addEventListener("mousedown", keepFocus, true);
        const selectAlreadySelected = (event: MouseEvent | KeyboardEvent) => {
            if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
            const target = event instanceof KeyboardEvent
                ? picker.$datepicker.querySelector<HTMLElement>(".air-datepicker-cell.-day-.-focus-")
                : event.target instanceof Element ? event.target.closest<HTMLElement>(".air-datepicker-cell.-day-") : null;
            if (!target?.classList.contains("-selected-") || !target.dataset.jujuDate || target.classList.contains("-disabled-")) return;
            event.preventDefault();
            event.stopPropagation();
            void picker.selectDate(dateToCarrier(target.dataset.jujuDate));
        };
        picker.$datepicker.addEventListener("click", selectAlreadySelected, true);
        input.addEventListener("keydown", selectAlreadySelected, true);
        return () => {
            dismiss?.();
            document.removeEventListener("mousedown", keepFocus, true);
            picker.$datepicker.removeEventListener("click", selectAlreadySelected, true);
            input.removeEventListener("keydown", selectAlreadySelected, true);
            position.dispose();
            picker.destroy();
            pickerRef.current = null;
        };
        // Recreate only when presentation/constraints or externally controlled value changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, props.locale, props.timeZone, props.now, props.format, props.min, props.max, props.placement, props.presetPanelLabel, JSON.stringify(props.disabledDates)]);

    useEffect(() => {
        if (userCommit.current) { userCommit.current = false; return; }
        const picker = pickerRef.current;
        if (!picker || valueError) return;
        pending.current = null;
        setDraftDate(null);
        picker.clear({ silent: true });
        const dates = [value.start, closedEnd(value)].filter((date): date is string => !!date);
        syncing.current = true;
        if (dates.length) void picker.selectDate(dates.map(dateToCarrier), { silent: true });
        showRange(picker, value);
        syncing.current = false;
        // Track the scalar range endpoints, not the caller's object identity.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value.start, value.endExclusive, valueError, format]);

    let activePreset: string | null = null;
    try { activePreset = draftDate ? null : matchingDateRangePreset(value, props.now, props.timeZone); } catch { /* Invalid context is reported by validation. */ }

    const messages = validationMessages({ error: error || valueError || undefined, info: props.hint });
    return <div className="ju-field ju-air-picker-field">
        {(props.label || messages.length > 0) && <div className="ju-field-heading">
            {props.label && <label htmlFor={id} className={`ju-field-label${props.labelHidden ? " sr-only" : ""}`}>{props.label}</label>}
            <JuMessageIcon fieldId={id} messages={messages} hiddenLabel={props.labelHidden || !props.label} />
        </div>}
        <span className="ju-air-picker-control">
            <input ref={inputRef} id={id} type="text" className={`ju-input ju-air-picker-input${displayDates.length === 2 ? " ju-date-range-input-with-display" : ""}`} aria-label={props.label}
                aria-invalid={!!(error || valueError)} aria-describedby={messages.length ? `${id}-validation` : undefined} disabled={props.disabled} readOnly
                placeholder={props.placeholder ?? (props.locale.toLowerCase().startsWith("zh") ? "请选择开始和结束日期" : "Select start and end dates")} autoComplete="off"
                onFocus={() => { if (!props.readOnly) showPicker(pickerRef.current); }}
                onClick={() => { if (!props.readOnly) showPicker(pickerRef.current); }}
            />
            {displayDates.length === 2 && <span className={`ju-date-range-display${props.disabled ? " is-disabled" : ""}`} aria-hidden="true">
                <span>{displayDates[0]}</span>
                <svg width="20" height="10" viewBox="0 0 20 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M0.8 6H16 M8 2L16 6L8 10" />
                </svg>
                <span>{displayDates[1]}</span>
            </span>}
            <span aria-hidden="true" className="ju-air-picker-icon"><CalendarDays size={16} /></span>
            {value.start && value.endExclusive && !props.disabled && !props.readOnly && !props.required && props.clearable !== false && <button type="button" className="ju-air-picker-clear" aria-label={props.locale.toLowerCase().startsWith("zh") ? `清空${props.label ?? "日期范围"}` : `Clear ${props.label ?? "date range"}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { pending.current = null; setDraftDate(null); pickerRef.current?.clear({ silent: true }); if (inputRef.current) inputRef.current.value = ""; setDisplayDates([]); commit({ start: null, endExclusive: null }); }}><X size={14} aria-hidden="true" /></button>}
        </span>
        <span className="sr-only" aria-live="polite">{draftDate ? (props.locale.toLowerCase().startsWith("zh") ? "已选择开始日期，请选择结束日期。" : "Start date selected. Choose an end date.") : ""}</span>
        {props.presetPanelLabel && createPortal(<div role="group" aria-label={props.presetPanelLabel}>
            {dateRangePresets.map((preset) => {
                let range: DateRange | null = null;
                try { range = presetDateRange(preset, props.now, props.timeZone); } catch { /* Invalid context disables presets. */ }
                const disabled = !range || !!validateDateRange(range, props) || props.disabled || props.readOnly;
                return <button key={preset} type="button" disabled={disabled} aria-pressed={activePreset === preset}
                    onClick={() => {
                        const picker = pickerRef.current;
                        if (!range || !picker || !commit(range)) return;
                        picker.clear({ silent: true });
                        picker.setFocusDate(false);
                        picker.$datepicker.classList.remove("-disabled-range-");
                        pending.current = null;
                        setDraftDate(null);
                        syncing.current = true;
                        void picker.selectDate([dateToCarrier(range.start!), dateToCarrier(closedEnd(range)!)], { silent: true });
                        showRange(picker, range);
                        syncing.current = false;
                        picker.setViewDate(dateToCarrier(range.start!));
                    }}>{preset}</button>;
            })}
        </div>, presetContainer)}
    </div>;
}
