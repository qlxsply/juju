import { clsx } from "clsx";
import toto from "./toto.module.css";
import { isDesktop, onAppEvent, onFocusChanged, focusToolWindow, openSettingsWindow } from "../../sdk/windows/host";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, CalendarClock, ClipboardList, Plus, RefreshCw, Settings2 } from "lucide-react";
import { Temporal } from "@js-temporal/polyfill";
import {
    JuButton,
    JuCheckbox,
    JuDateTimePicker,
    JuDialog,
    JuInput,
    JuStatusBar,
    JuText,
    JuTextarea,
} from "../../components/ju";
import { TotoTaskList } from "./TotoTaskList";
import { displayPlanTime, makeNextPlan, nextOptions, type NextOption } from "./next-plan";
import { totoCurrentWallTime, totoPickerValueToWallTime, totoReminderFromPlan, totoWallTimeToPickerValue } from "./toto-date-time";
import type { TotoItem, TotoQuickPreview, TotoToolSettings } from "./model";
import { WindowActions } from "../../components/shell/WindowFrame";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";
import { begin, recordInfo, type Trace } from "../../sdk/diagnostics";
import { findShortcutConflicts, matchesShortcut, shortcutIsEnabled } from "../../sdk/config/shortcuts";
import { totoShortcuts } from "./model";
import { useTimeContext } from "../../components/date-time/time-context";
import {
    addTotoNextItem,
    addTotoQuickItem,
    defaultTotoToolSettings,
    finishTotoItemWithNote,
    loadTotoItems,
    loadTotoSettings,
    openTotoHistoryWindow,
    previewTotoQuickItem,
    updateTotoItemFull,
} from "./client";

type ItemDialogMode = "add" | "edit" | "detail" | "complete" | "cancel" | null;

const timeHint = [
    "绝对时间",
    "HHmm（当天） · ddHHmm（本月）",
    "MMddHHmm（本年） · yyyyMMddHHmm",
    "+HHmm（每个 +：一天）",
    "W星期HHmm（每个 W：一周；星期 1–7 为周一至周日）",
    "WHHmm（下一周的同一星期），W 不区分大小写",
    "",
    "相对时间（H、M 不区分大小写）",
    "H小时M分钟 · H小时 · M分钟",
    "",
    "提醒时间",
    "@提前分钟：可省略或留空，使用设置中的默认提前分钟",
].join("\n");

const quickEntryHint = `完整语法：[事项内容] @计划时间@提前提醒分钟\n普通内容可不加方括号，内容包含 @ [ ] 时使用方括号\n\n${timeHint}`;
const nextHint = `只需输入计划时间，可追加 @提前提醒分钟，例如 W51700@30。\n\n${timeHint}`;

interface NextDraft {
    option: NextOption;
    input: string;
    now: string;
}

function previewNext(item: TotoItem, draft: NextDraft, minutes: number) {
    if (draft.option === "自定义" && !draft.input.trim()) return null;
    try {
        return { plan: makeNextPlan(item, draft.option, draft.input, draft.now, minutes) };
    } catch (reason) {
        return { error: reason instanceof Error ? reason.message : String(reason) };
    }
}

export function TotoToolWindow() {
    const timeContext = useTimeContext();
    const clockRef = useRef<{ now: string | number; startedAt: number } | null>(null);
    const mainRef = useRef<HTMLElement | null>(null);
    const initialFocusDone = useRef(false);
    const [items, setItems] = useState<TotoItem[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [toolSettings, setToolSettings] = useState<TotoToolSettings>(defaultTotoToolSettings);
    const [mode, setMode] = useState<ItemDialogMode>(null);
    const [target, setTarget] = useState<TotoItem | null>(null);
    const [quickInput, setQuickInput] = useState("");
    const [quickPreview, setQuickPreview] = useState<TotoQuickPreview | null>(null);
    const [content, setContent] = useState("");
    const [usePlan, setUsePlan] = useState(false);
    const [planDate, setPlanDate] = useState("");
    const [planTime, setPlanTime] = useState("");
    const [useReminder, setUseReminder] = useState(false);
    const [reminderDate, setReminderDate] = useState("");
    const [reminderTime, setReminderTime] = useState("");
    const [planValidationError, setPlanValidationError] = useState<string | null>(null);
    const [reminderValidationError, setReminderValidationError] = useState<string | null>(null);
    const [reminderSyncError, setReminderSyncError] = useState("");
    const [reminderPickerVersion, setReminderPickerVersion] = useState(0);
    const [notes, setNotes] = useState("");
    const [nextDraft, setNextDraft] = useState<NextDraft | null>(null);
    const canContinue = mode === "complete" && !!target?.planned_at;
    const draft = canContinue ? nextDraft : null;
    const nextPreview = useMemo(() => draft && target
        ? previewNext(target, draft, Number(toolSettings.default_remind_minutes))
        : null, [draft, target, toolSettings.default_remind_minutes]);
    const nextPlan = nextPreview?.plan;
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const dialogTrace = useRef<Trace | undefined>(undefined);
    useEffect(() => {
        const trace = dialogTrace.current;
        if (!trace) return;
        recordInfo(trace, mode ? `dialog.shown.${mode}` : "dialog.closed");
        if (!mode) dialogTrace.current = undefined;
    }, [mode]);
    const selected = items.find((item) => item.id === selectedId) ?? null;
    useEffect(() => {
        clockRef.current = { now: timeContext.now, startedAt: performance.now() };
    }, [timeContext.now]);
    useEffect(() => {
        if (initialFocusDone.current || !selectedId || mode) return;
        initialFocusDone.current = true;
        if (document.activeElement === document.body) mainRef.current?.querySelector<HTMLElement>("tr[tabindex='0']")?.focus({ preventScroll: true });
    }, [selectedId, mode]);

    const refresh = useCallback(async () => {
        try {
            const rows = await loadTotoItems();
            setItems(rows);
            setSelectedId((id) => rows.some((item) => item.id === id) ? id : rows[0]?.id ?? null);
            setError("");
        } catch (reason) {
            setError(`读取 Toto 数据失败：${String(reason)}`);
        }
    }, []);

    useEffect(() => {
        if (!isDesktop()) return;
        const stop = onAppEvent("toto:items-changed", () => { if (!busyRef.current) void refresh(); });
        return () => { void stop.then(unlisten => unlisten()); };
    }, [refresh]);

    useEffect(() => {
        if (!isDesktop()) return;
        let active = true;
        let unlisten: (() => void) | undefined;
        void onAppEvent("toto:settings-file-changed", () => {
            void loadTotoSettings()
                .then(loaded => { if (active) setToolSettings(loaded); })
                .catch((reason: unknown) => { if (active) setError(`读取 ToTo 设置失败：${String(reason)}`); });
        }).then((stop) => { if (active) unlisten = stop; else stop(); });
        return () => { active = false; unlisten?.(); };
    }, []);

    useEffect(() => {
        if (!isDesktop()) return;
        let active = true;
        let unlisten: (() => void) | undefined;
        void onFocusChanged((focused) => {
            if (!focused) return;
            if (document.activeElement === document.body && !document.querySelector('[role="dialog"]')) {
                mainRef.current?.querySelector<HTMLElement>("tr[tabindex='0']")?.focus({ preventScroll: true });
            }
            void refresh();
            void loadTotoSettings()
                .then((loaded) => { if (active) setToolSettings(loaded); })
                .catch((reason: unknown) => { if (active) setError(`读取 Toto 设置失败：${String(reason)}`); });
        }).then((stopListening) => {
            if (active) unlisten = stopListening;
            else stopListening();
        });
        return () => {
            active = false;
            unlisten?.();
        };
    }, [refresh]);

    useEffect(() => {
        if (!notice) return;
        const timer = window.setTimeout(() => setNotice(""), 3500);
        return () => window.clearTimeout(timer);
    }, [notice]);

    useEffect(() => {
        let active = true;
        void Promise.all([loadTotoItems(), loadTotoSettings()])
            .then(([rows, loadedSettings]) => {
                if (!active) return;
                setItems(rows);
                setSelectedId(rows[0]?.id ?? null);
                setToolSettings(loadedSettings);
            })
            .catch((reason: unknown) => setError(`读取 Toto 数据失败：${String(reason)}`));
        return () => { active = false; };
    }, [refresh]);

    useEffect(() => {
        if (!quickInput.trim() || mode !== "add") {
            return;
        }
        let active = true;
        const timer = window.setTimeout(() => {
            void previewTotoQuickItem(quickInput, timeContext)
                .then((preview) => { if (active) { setQuickPreview(preview); setError(""); } })
                .catch((reason: unknown) => { if (active) { setQuickPreview(null); setError(String(reason)); } });
        }, 120);
        return () => { active = false; window.clearTimeout(timer); };
    }, [quickInput, mode, timeContext]);

    const openAdd = () => {
        dialogTrace.current = begin("toto.addQuick");
        recordInfo(dialogTrace.current, "dialog.open.add");
        setQuickInput("");
        setQuickPreview(null);
        setError("");
        setMode("add");
    };

    const openEdit = (item: TotoItem) => {
        setTarget(item);
        setContent(item.content);
        setUsePlan(item.planned_at !== null);
        setPlanDate(item.planned_at?.slice(0, 10) ?? "");
        setPlanTime(item.planned_at?.slice(11, 16) ?? "");
        setUseReminder(item.reminder_at !== null);
        setReminderDate(item.reminder_at?.slice(0, 10) ?? "");
        setReminderTime(item.reminder_at?.slice(11, 16) ?? "");
        setPlanValidationError(null);
        setReminderValidationError(null);
        setReminderSyncError("");
        setNotes(item.notes);
        setError("");
        setMode("edit");
    };

    const openEnd = (item: TotoItem, endMode: "complete" | "cancel") => {
        dialogTrace.current = begin("toto.finish");
        recordInfo(dialogTrace.current, `dialog.open.${endMode}`);
        setTarget(item);
        setNextDraft(null);
        setNotes(item.notes);
        setError("");
        setMode(endMode);
    };

    const currentTime = useCallback(() => {
        const clock = clockRef.current;
        const elapsed = clock ? Math.max(0, Math.floor(performance.now() - clock.startedAt)) : 0;
        const instant = Temporal.Instant.from(timeContext.now).add({ milliseconds: elapsed });
        return instant.toZonedDateTimeISO(timeContext.timeZone).toPlainDateTime()
            .toString({ smallestUnit: "second" }).replace("T", " ");
    }, [timeContext]);

    const changeNext = (option: NextOption | null, input = "") => {
        setError("");
        setNextDraft(option ? { option, input, now: currentTime() } : null);
    };

    const syncReminderFromPlan = (date: string, time: string) => {
        setUseReminder(true);
        setReminderValidationError(null);
        setReminderSyncError("");
        if (reminderValidationError) setReminderPickerVersion((version) => version + 1);
        try {
            const next = totoReminderFromPlan(date, time, Number(toolSettings.default_remind_minutes ?? 5), timeContext.timeZone);
            setReminderDate(next.date);
            setReminderTime(next.time);
        } catch {
            if (!reminderDate || !reminderTime) {
                const clock = clockRef.current;
                const fallback = totoCurrentWallTime({ ...timeContext, now: clock?.now ?? timeContext.now }, clock ? performance.now() - clock.startedAt : 0);
                setReminderDate(fallback.date);
                setReminderTime(fallback.time);
            }
            setReminderSyncError("无法按默认提前分钟计算有效的提醒时间，请手动设置提醒时间。");
        }
    };

    const save = useCallback(async (trigger: "inputEnter" | "textareaEnter" | "button" = "button") => {
        const trace = mode === "add" || mode === "complete" || mode === "cancel" ? dialogTrace.current : undefined;
        if (trace) recordInfo(trace, `dialog.${busyRef.current ? "busy" : "submit"}.${mode}.${trigger}`);
        if (busyRef.current || (draft && !nextPlan)) return;
        busyRef.current = true;
        setBusy(true);
        setError("");
        try {
            if (mode === "add") {
                const preview = await previewTotoQuickItem(quickInput, timeContext);
                setQuickPreview(preview);
                if (trace) recordInfo(trace, "request.addQuick");
                await addTotoQuickItem(quickInput, timeContext, trace);
                setNotice("事项已新增。");
            } else if (mode === "edit" && target) {
                if (usePlan && planValidationError) throw new Error(`计划时间无效：${planValidationError}`);
                if (useReminder && reminderValidationError) throw new Error(`提醒时间无效：${reminderValidationError}`);
                if (useReminder && reminderSyncError) throw new Error(reminderSyncError);
                if (usePlan && (!planDate || !planTime)) {
                    throw new Error("请选择有效计划日期和 24 小时制时间。");
                }
                if (useReminder && (!reminderDate || !reminderTime)) {
                    throw new Error("请选择有效提醒日期和 24 小时制时间。");
                }
                if (usePlan && planDate && planTime) {
                    Temporal.PlainDateTime.from(`${planDate}T${planTime}`)
                        .toZonedDateTime(timeContext.timeZone, { disambiguation: "reject" });
                }
                if (useReminder && reminderDate && reminderTime) {
                    Temporal.PlainDateTime.from(`${reminderDate}T${reminderTime}`)
                        .toZonedDateTime(timeContext.timeZone, { disambiguation: "reject" });
                }
                const plannedAt = usePlan && planDate && planTime ? `${planDate} ${planTime}` : null;
                const remindAt = useReminder && reminderDate && reminderTime ? `${reminderDate} ${reminderTime}` : null;
                await updateTotoItemFull(target, content, plannedAt, remindAt, notes);
                setNotice("事项已更新。");
            } else if ((mode === "complete" || mode === "cancel") && target) {
                if (nextPlan && nextPlan.plannedAt <= currentTime()) {
                    throw new Error("下一次计划时间已过，请重新选择。");
                }
                if (trace) {
                    const selection = target.id === selectedId ? "selected" : "selectionChanged";
                    recordInfo(trace, `request.finish.${mode}.${selection}.${notes === target.notes ? "unchanged" : "noteChanged"}`);
                }
                const status = await finishTotoItemWithNote(target, mode === "complete", notes, trace);
                if (trace) recordInfo(trace, status === "已完成" ? "result.completed" : "result.cancelled");
                if (status === "已完成" && nextPlan) {
                    try {
                        await addTotoNextItem(target.content, nextPlan, timeContext, trace);
                        setNotice(`事项已完成，下一次已安排至 ${displayPlanTime(nextPlan.plannedAt)}。`);
                    } catch (reason) {
                        if (trace) recordInfo(trace, "result.nextFailed");
                        setNotice("");
                        setMode(null);
                        await refresh();
                        const message = reason instanceof Error ? reason.message : String(reason);
                        setError(`本次事项已完成，续排未成功，请检查进行中列表。${message}`);
                        return;
                    }
                } else {
                    setNotice(`事项${status}。`);
                }
            }
            if (trace && mode === "add") recordInfo(trace, "result.added");
            setMode(null);
            await refresh();
        } catch (reason) {
            if (trace) recordInfo(trace, "result.failed");
            setError(String(reason));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    }, [content, currentTime, draft, mode, nextPlan, notes, planDate, planTime, planValidationError, quickInput, refresh, reminderDate, reminderTime, reminderValidationError, reminderSyncError, selectedId, target, timeContext, usePlan, useReminder]);

    const showDetails = (item: TotoItem) => {
        setTarget(item);
        setMode("detail");
    };

    useEffect(() => toolCloseCoordinator.register("toto", async (reason) => {
        if (reason === "evict") return !busyRef.current && mode === null;
        if (busyRef.current) {
            setError("正在保存事项，请稍后再关闭。");
            return false;
        }
        const changed = mode === "add" ? !!quickInput.trim()
            : mode === "edit" && target ? content !== target.content || notes !== target.notes
                || usePlan !== (target.planned_at !== null)
                || (usePlan && `${planDate} ${planTime}` !== target.planned_at?.slice(0, 16))
                || useReminder !== (target.reminder_at !== null)
                || (useReminder && `${reminderDate} ${reminderTime}` !== target.reminder_at?.slice(0, 16))
            : (mode === "complete" || mode === "cancel") && !!target && (notes !== target.notes || !!draft?.option);
        if (!changed) return true;
        if (reason !== "window" && isDesktop()) {
            await focusToolWindow();
        }
        return window.confirm("事项尚有未保存的更改，仍要关闭 ToTo 吗？");
    }), [content, draft, mode, notes, planDate, planTime, quickInput, reminderDate, reminderTime, target, usePlan, useReminder]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            if (mode) {
                if (event.key === "Enter" && !event.isComposing && !event.shiftKey && !event.altKey
                    && event.target instanceof HTMLInputElement) {
                    event.preventDefault();
                    void save("inputEnter");
                    return;
                }
                if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLTextAreaElement
                    && (!event.shiftKey && !event.altKey || event.ctrlKey)) {
                    event.preventDefault();
                    void save("textareaEnter");
                    return;
                }
                return;
            }
            const entries = totoShortcuts(toolSettings).filter(entry => entry.contexts.includes("main"));
            const conflicts = findShortcutConflicts(entries);
            const shortcut = entries.find(({ id, value }) => shortcutIsEnabled(conflicts, id) && matchesShortcut(value, event))?.id;
            if (!shortcut || event.repeat) return;
            event.preventDefault();
            if (shortcut === "shortcut_add") openAdd();
            else if (shortcut === "shortcut_history") void openTotoHistoryWindow();
            else if (shortcut === "shortcut_refresh") void refresh();
            else if (shortcut === "shortcut_detail" && selected) showDetails(selected);
            else if (shortcut === "shortcut_edit" && selected) openEdit(selected);
            else if (shortcut === "shortcut_complete" && selected) openEnd(selected, "complete");
            else if (shortcut === "shortcut_cancel" && selected) openEnd(selected, "cancel");
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [mode, refresh, save, selected, toolSettings]);

    const dialogTitle = mode === "add" ? "新增" : mode === "edit" ? "编辑" : mode === "complete" ? "完成" : mode === "cancel" ? "取消" : "详情";

    return (
        <div className={toto.toolWindow}>
            <WindowActions>
                <div className={toto.toolActions}>
                    <JuButton size="compact" onClick={openAdd}><Plus className="ju-icon" /> 新增</JuButton>
                    <JuButton size="compact" variant="outline" onClick={() => void openTotoHistoryWindow()}><ClipboardList className="ju-icon" /> 历史</JuButton>
                    <JuButton size="compact" variant="outline" onClick={() => void refresh()}><RefreshCw className="ju-icon" /> 刷新</JuButton>
                    <JuButton size="compact" variant="outline" onClick={() => void openSettingsWindow("toto")}><Settings2 className="ju-icon" /> 设置</JuButton>
                </div>
            </WindowActions>
            {error && mode === null && <p className={clsx("ju-error", toto.toolError)} role="alert">{error}</p>}
            <main ref={mainRef} className={toto.mainGrid}>
                <TotoTaskList items={items} selectedId={selectedId}
                    onSelect={(item) => setSelectedId(item.id)} onOpen={showDetails} />
            </main>
            <footer className={toto.toolFooter}><JuStatusBar><span role={notice ? "status" : undefined}>{notice || `进行中：${items.length} 项`}</span><span>Alt+A 新增 · Alt+Q 历史 · Alt+R 刷新 · Alt+D 详情 · Alt+E 编辑 · Alt+F 完成 · Alt+C 取消</span></JuStatusBar></footer>
            <JuDialog
                title={dialogTitle}
                className={clsx(mode === "edit" ? toto.itemDialogEdit : mode === "detail" || mode === "complete" || mode === "cancel" ? toto.itemDialogExpanded : undefined,
                    canContinue && toto.scheduleDialog)}
                open={mode !== null}
                onOpenChange={(open) => { if (!open && !busyRef.current) { setError(""); setMode(null); } }}
                footer={mode === "detail" ? <JuButton onClick={() => setMode(null)}>关闭</JuButton> : <>
                    <JuButton variant="outline" disabled={busy} onClick={() => setMode(null)}>取消</JuButton>
                    <JuButton loading={busy} disabled={!!draft && !nextPlan} onClick={() => void save()}>
                        {draft ? "完成并续排" : canContinue ? "确认完成" : mode === "complete" || mode === "cancel" ? "确认" : mode === "edit" ? "保存" : "新增"}
                    </JuButton>
                </>}
            >
                {mode === "add" && <div className={toto.quickEditor}>
                    <JuInput label="事项内容" hint={quickEntryHint} autoFocus value={quickInput}
                        onChange={(event) => { setQuickInput(event.currentTarget.value); setQuickPreview(null); }}
                        placeholder="写周报 @1630" />
                    <div className={clsx(toto.quickPreview, error && toto.invalid)}><JuText>{error || (quickPreview ? `${quickPreview.content} ${quickPreview.plannedAt ?? "无计划时间"}${quickPreview.reminderAt ? ` 提醒 ${quickPreview.reminderAt}` : ""}` : "输入事项内容及计划时间")}</JuText></div>
                </div>}
                {mode === "edit" && <div className={toto.editForm}>
                    <JuInput label="事项内容" value={content} onChange={(event) => setContent(event.currentTarget.value)} />
                    <div className={toto.timePair}>
                        <section>
                            <JuCheckbox ariaLabel="启用计划时间" label="计划时间" checked={usePlan} onCheckedChange={(checked) => {
                                setUsePlan(checked);
                                if (checked) {
                                    const clock = clockRef.current;
                                    const next = planDate && planTime
                                        ? { date: planDate, time: planTime }
                                        : totoCurrentWallTime({ ...timeContext, now: clock?.now ?? timeContext.now }, clock ? performance.now() - clock.startedAt : 0);
                                    setPlanDate(next.date);
                                    setPlanTime(next.time);
                                    syncReminderFromPlan(next.date, next.time);
                                }
                                else { setUseReminder(false); setReminderSyncError(""); }
                            }} />
                            <JuDateTimePicker {...timeContext} label="计划时间" labelHidden disabled={!usePlan} required={usePlan}
                                value={totoWallTimeToPickerValue(planDate, planTime, timeContext.timeZone)}
                                onValidationError={setPlanValidationError}
                                onChange={(value) => {
                                    const next = totoPickerValueToWallTime(value, timeContext.timeZone);
                                    setPlanDate(next.date);
                                    setPlanTime(next.time);
                                    syncReminderFromPlan(next.date, next.time);
                                }} />
                        </section>
                        <section>
                            <JuCheckbox ariaLabel="启用提醒时间" label="提醒时间" checked={useReminder} onCheckedChange={(checked) => {
                                if (checked && (!reminderDate || !reminderTime)) {
                                    const clock = clockRef.current;
                                    const next = totoCurrentWallTime({ ...timeContext, now: clock?.now ?? timeContext.now }, clock ? performance.now() - clock.startedAt : 0);
                                    setReminderDate(next.date);
                                    setReminderTime(next.time);
                                    setReminderValidationError(null);
                                    setReminderSyncError("");
                                    if (reminderValidationError) setReminderPickerVersion((version) => version + 1);
                                }
                                setUseReminder(checked);
                            }} />
                            <JuDateTimePicker key={reminderPickerVersion} {...timeContext} label="提醒时间" labelHidden disabled={!useReminder} required={useReminder}
                                value={totoWallTimeToPickerValue(reminderDate, reminderTime, timeContext.timeZone)}
                                onValidationError={setReminderValidationError}
                                onChange={(value) => { const next = totoPickerValueToWallTime(value, timeContext.timeZone); setReminderDate(next.date); setReminderTime(next.time); setReminderSyncError(""); }} />
                            {useReminder && reminderSyncError && <p className="ju-error" role="alert"><JuText>{reminderSyncError}</JuText></p>}
                        </section>
                    </div>
                    <JuTextarea label="备注" value={notes} onChange={(event) => setNotes(event.currentTarget.value)} />
                </div>}
                {(mode === "complete" || mode === "cancel") && <div className={toto.endForm}>
                    <p><JuText>确认{mode === "complete" ? "完成" : "取消"}：{target?.content}</JuText></p>
                    <JuTextarea label={mode === "complete" ? "完成备注" : "取消备注"} value={notes} disabled={busy}
                        onChange={(event) => setNotes(event.currentTarget.value)} />
                    {canContinue && <section className={toto.nextSection}>
                        <div className={toto.nextOptions} role="group" aria-label="下一次计划">
                            <span>下一次计划</span>
                            {[null, ...nextOptions].map(option => <JuButton key={option ?? "不续排"} disabled={busy}
                                variant="outline" aria-pressed={option === (draft?.option ?? null)}
                                onClick={() => changeNext(option, draft?.input)}>{option ?? "不续排"}</JuButton>)}
                        </div>
                        <JuInput key={draft?.option === "自定义" ? "custom" : "preset"} label="快捷时间" hint={nextHint}
                            autoFocus={draft?.option === "自定义"} disabled={busy || draft?.option !== "自定义"}
                            placeholder={draft?.option === "自定义" ? "例如 +0900 或 W51700@30" : "选择自定义后输入"}
                            value={draft?.option === "自定义" ? draft.input : ""}
                            onChange={event => changeNext("自定义", event.currentTarget.value)} />
                        <div className={clsx(toto.quickPreview, toto.nextPreview, nextPreview?.error && toto.invalid)} role="status">
                            {nextPlan && draft ? <>
                                <span><CalendarClock className="ju-icon" aria-hidden />计划时间：{displayPlanTime(nextPlan.plannedAt)}</span>
                                <span><Bell className="ju-icon" aria-hidden />提醒时间：{nextPlan.reminderAt ? displayPlanTime(nextPlan.reminderAt) : "无提醒"}
                                    {nextPlan.reminderAt && nextPlan.reminderAt <= draft.now &&
                                        <strong className={toto.nextWarning}>可能立即提醒</strong>}
                                </span>
                            </> : nextPreview?.error || (draft ? "请输入下一次计划时间。" : "仅完成本次事项。选择续排后，将复制事项内容，不复制备注。")}
                        </div>
                    </section>}
                </div>}
                {mode === "detail" && target && <dl className={toto.itemDetail}>{[["事项内容", target.content], ["计划时间", target.planned_at ?? "—"], ["提醒时间", target.reminder_at ?? "—"], ["创建时间", target.created_at], ["提醒状态", target.reminder_status], ["响铃时间", target.reminded_at ?? "—"], ["备注", target.notes || "—"]].map(([label, value]) => <div key={label}><dt><JuText>{label}</JuText></dt><dd><JuText>{value}</JuText></dd></div>)}</dl>}
                {error && mode !== "add" && <p className="ju-error" role="alert"><JuText>{error}</JuText></p>}
            </JuDialog>
        </div>
    );
}
