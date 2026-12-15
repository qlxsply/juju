import { useCallback, useEffect, useRef, useState } from "react";
import { Temporal } from "@js-temporal/polyfill";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { JuButton, JuDialog, JuIconButton, JuInput, JuScrollArea } from "../ju";
import { fetchHolidayAnnouncement, getHolidayRange, setHolidayOverrides, toggleHolidayOverrides, type DayInfo, type HolidaySnapshot } from "../../services/holidays";
import "./holiday-settings.css";

const pad = (n: number) => String(n).padStart(2, "0");
const civil = (year: number, month: number, day: number) => `${String(year).padStart(4, "0")}-${pad(month)}-${pad(day)}`;
const localToday = () => {
    const date = new Date();
    return civil(date.getFullYear(), date.getMonth() + 1, date.getDate());
};
export function HolidaySettingsPage({ onMessage }: { onMessage: (message: string) => void }) {
    const [today] = useState(localToday);
    const [year, setYear] = useState(Number(today.slice(0, 4)));
    const [month, setMonth] = useState(Number(today.slice(5, 7)));
    const [batch, setBatch] = useState(false);
    const [chosen, setChosen] = useState<Map<string, boolean>>(() => new Map());
    const [sourceOffDay, setSourceOffDay] = useState<boolean | null>(null);
    const [remark, setRemark] = useState("");
    const [annualOpen, setAnnualOpen] = useState(false);
    const [loaded, setLoaded] = useState<{ year: number; month: number; data: HolidaySnapshot } | null>(null);
    const [annual, setAnnual] = useState<{ year: number; data: HolidaySnapshot } | null>(null);
    const [loadError, setLoadError] = useState("");
    const [annualError, setAnnualError] = useState("");
    const [revision, setRevision] = useState(0);
    const [fetchingYears, setFetchingYears] = useState<Set<number>>(() => new Set());
    const [saving, setSaving] = useState(false);
    const gridRef = useRef<HTMLDivElement>(null);
    const editRef = useRef<HTMLDivElement>(null);
    const first = Temporal.PlainDate.from(civil(year, month, 1));
    const gridStart = first.subtract({ days: first.dayOfWeek - 1 }).toString();
    const gridEnd = Temporal.PlainDate.from(gridStart).add({ days: 41 }).toString();
    const refresh = useCallback(() => setRevision((n) => n + 1), []);
    const snapshot = loaded?.year === year && loaded.month === month ? loaded.data : null;
    const yearSnapshot = annual?.year === year ? annual.data : null;
    // Keep the previous complete grid visible until the requested month arrives.
    const displayedFirst = loaded ? Temporal.PlainDate.from(civil(loaded.year, loaded.month, 1)) : first;
    const displayedStart = displayedFirst.subtract({ days: displayedFirst.dayOfWeek - 1 });
    const dates = Array.from({ length: 42 }, (_, index) => displayedStart.add({ days: index }).toString());

    useEffect(() => {
        const timer = window.setInterval(refresh, 10_000);
        return () => window.clearInterval(timer);
    }, [refresh]);

    useEffect(() => {
        let active = true;
        void getHolidayRange(gridStart, gridEnd, year)
            .then((data) => {
                if (!active) return;
                setLoaded({ year, month, data });
                setLoadError("");
            })
            .catch((error: unknown) => { if (active) { setLoaded(null); setLoadError(`读取日历失败：${String(error)}`); } });
        return () => { active = false; };
    }, [year, month, gridStart, gridEnd, revision]);

    useEffect(() => {
        let active = true;
        void getHolidayRange(civil(year, 1, 1), civil(year, 12, 31), year)
            .then((data) => { if (active) { setAnnual({ year, data }); setAnnualError(""); } })
            .catch((error: unknown) => { if (active) { setAnnual(null); setAnnualError(`读取年度调整失败：${String(error)}`); } });
        return () => { active = false; };
    }, [year, revision]);

    const removeDate = (date: string) => {
        const next = new Map(chosen);
        next.delete(date);
        setChosen(next);
        if (!next.size) setSourceOffDay(null);
    };
    const selectDay = (day: DayInfo) => {
        if (!batch || saving) return;
        if (chosen.has(day.date)) { removeDate(day.date); return; }
        if (sourceOffDay !== null && sourceOffDay !== day.isOffDay) return;
        if (sourceOffDay === null) setSourceOffDay(day.isOffDay);
        setChosen(new Map(chosen).set(day.date, day.isManual));
    };
    const cancel = useCallback(() => {
        setBatch(false);
        setChosen(new Map());
        setSourceOffDay(null);
        setRemark("");
        window.setTimeout(() => editRef.current?.querySelector<HTMLButtonElement>("[data-holiday-adjust]")?.focus(), 0);
    }, []);
    useEffect(() => {
        const onCancel = (event: Event) => {
            if (!batch) return;
            event.preventDefault();
            if (!saving) cancel();
        };
        window.addEventListener("juju:cancel-active-operation", onCancel);
        return () => window.removeEventListener("juju:cancel-active-operation", onCancel);
    }, [batch, saving, cancel]);
    const move = (delta: number) => {
        const date = first.add({ months: delta });
        if (date.year < 2 || date.year > 9998) return;
        setYear(date.year);
        setMonth(date.month);
    };
    const apply = async () => {
        if (sourceOffDay === null || !chosen.size) return;
        setSaving(true);
        try {
            await toggleHolidayOverrides([...chosen].map(([date, isManual]) => ({ date, isManual })), sourceOffDay, remark);
            cancel();
            refresh();
        } catch (error) {
            onMessage(`保存节假日设置失败：${String(error)}`);
            refresh();
        } finally { setSaving(false); }
    };
    const restore = async (date: string) => {
        setSaving(true);
        try { await setHolidayOverrides([date], null); refresh(); }
        catch (error) { onMessage(`恢复节假日设置失败：${String(error)}`); }
        finally { setSaving(false); }
    };
    const update = async () => {
        const target = year;
        setFetchingYears((years) => new Set(years).add(target));
        try { await fetchHolidayAnnouncement(target); refresh(); }
        catch (error) { onMessage(`获取 ${target} 年公告失败：${String(error)}`); }
        finally { setFetchingYears((years) => { const next = new Set(years); next.delete(target); return next; }); }
    };
    const adjustments = yearSnapshot?.days.filter((day) => day.source !== "default" || day.isManual) ?? [];
    const selectedDates = [...chosen.keys()].sort();
    const busy = fetchingYears.has(year) || snapshot?.fetching || yearSnapshot?.fetching;

    return <section className="holiday-page">
        <JuScrollArea className="holiday-alerts">
            {(snapshot?.manualError || yearSnapshot?.manualError) && <p role="alert" className="holiday-error">{snapshot?.manualError ?? yearSnapshot?.manualError}；请修复文件后再调整。</p>}
            {loadError && <p role="alert" className="holiday-error">{loadError}</p>}
            {annualError && <p role="alert" className="holiday-error">{annualError}</p>}
        </JuScrollArea>
        <div className="holiday-toolbar">
            <div className="holiday-controls">
                <JuIconButton label="上一年" size="compact" disabled={year <= 2} onClick={() => move(-12)}><ChevronsLeft size={16} /></JuIconButton>
                <JuIconButton label="上个月" size="compact" disabled={year === 2 && month === 1} onClick={() => move(-1)}><ChevronLeft size={16} /></JuIconButton>
                <strong className="holiday-month" aria-live="polite">{year} 年 {month} 月</strong>
                <JuIconButton label="下个月" size="compact" disabled={year === 9998 && month === 12} onClick={() => move(1)}><ChevronRight size={16} /></JuIconButton>
                <JuIconButton label="下一年" size="compact" disabled={year >= 9998} onClick={() => move(12)}><ChevronsRight size={16} /></JuIconButton>
            </div>
            <div className="holiday-actions">
                <JuButton variant="secondary" disabled={!!busy || !yearSnapshot} data-holiday-pending={!yearSnapshot && !!annual && !annualError || undefined} aria-busy={!!busy || !yearSnapshot} onClick={() => void update()}><span className="holiday-button-label">{(yearSnapshot ?? annual?.data)?.hasAnnouncement ? "更新" : "拉取"}</span></JuButton>
                <JuButton variant="secondary" onClick={() => setAnnualOpen(true)}>日期调整记录</JuButton>
            </div>
        </div>
        <div ref={gridRef} className={`holiday-grid${batch ? " is-editing" : ""}`} onKeyDown={(event) => {
            const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
            if (!batch || !step || !(event.target instanceof HTMLButtonElement)) return;
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".holiday-day")];
            let index = buttons.indexOf(event.target) + step;
            while (index >= 0 && index < buttons.length && buttons[index].disabled) index += step;
            if (index >= 0 && index < buttons.length) { event.preventDefault(); buttons[index].focus(); }
        }}>
            {["一", "二", "三", "四", "五", "六", "日"].map((day) => <div className="holiday-weekday" key={day}>周{day}</div>)}
            {dates.map((date, index) => {
                const day = loaded?.data.days[index];
                const changed = day && day.isWeekend !== day.isOffDay;
                const active = chosen.has(date);
                const incompatible = !!day && batch && sourceOffDay !== null && day.isOffDay !== sourceOffDay && !active;
                return <button key={date} type="button" tabIndex={-1} disabled={!snapshot || !day || incompatible || saving} aria-disabled={!batch || undefined} title={day ? `${date} ${day.isOffDay ? "休息日" : "工作日"}${changed ? " · 已调整" : ""}${day.isManual ? " · 手动设置" : ""}${day.label ? ` · ${day.label}` : ""}${incompatible ? " · 与已选日期类型不同" : ""}` : date} aria-label={day ? `${date} ${day.isOffDay ? "休息日" : "工作日"}${changed ? " 已调整" : ""}${day.isManual ? " 手动设置" : ""}${day.label ? ` ${day.label}` : ""}${incompatible ? " 与已选日期类型不同" : ""}` : `${date} 正在读取`} aria-pressed={active}
                    className={`holiday-day ${day ? (day.isOffDay ? "is-off-day" : "is-work-day") : ""} ${date.slice(0, 7) !== displayedFirst.toString().slice(0, 7) ? "other-month" : ""} ${day?.isManual ? "manual" : ""} ${incompatible ? "is-incompatible" : ""} ${active ? "selected" : ""} ${date === localToday() ? "today" : ""}`}
                    onClick={() => { if (day) selectDay(day); }}>
                    <span>{Number(date.slice(8))}</span>
                    {changed && <span className={`holiday-day-mark ${day.isOffDay ? "off" : "work"}`} aria-hidden="true">{day.isOffDay ? "休" : "班"}</span>}
                </button>;
            })}
        </div>
        <div className="holiday-legend"><span><b className="holiday-today-sample">今天</b></span><span><b className="holiday-legend-swatch work" /> 工作日</span><span><b className="holiday-legend-swatch off" /> 休息日</span><span><b className="holiday-day-mark off">休</b><b className="holiday-day-mark work">班</b> 调整日期</span><span><b className="holiday-manual-sample" /> 手动设置</span></div>
        <div ref={editRef} className="holiday-edit-section" onKeyDown={(event) => {
            if (!batch || event.key !== "ArrowUp" || !(event.target instanceof HTMLButtonElement)) return;
            event.preventDefault();
            gridRef.current?.querySelector<HTMLButtonElement>(".holiday-day.selected:not(:disabled), .holiday-day:not(:disabled)")?.focus();
        }}>
            {!batch ? <JuButton data-holiday-adjust data-holiday-pending={!snapshot && !!loaded && !loaded.data.manualError && !loadError || undefined} variant="secondary" disabled={!snapshot || !!snapshot.manualError} onClick={(event) => {
                setBatch(true);
                if (event.detail === 0) window.setTimeout(() => gridRef.current?.querySelector<HTMLButtonElement>(".holiday-day:not(:disabled)")?.focus(), 0);
            }}><span className="holiday-button-label">调整</span></JuButton> : <>
                <div className="holiday-selection">
                    <div aria-live="polite">已选日期 ({chosen.size}){sourceOffDay !== null && ` · ${sourceOffDay ? "休息日 → 工作日" : "工作日 → 休息日"}`}</div>
                    <div className="holiday-tags">{selectedDates.length ? selectedDates.map((date) => <button type="button" key={date} disabled={saving} aria-label={`移除 ${date}`} onClick={() => removeDate(date)}>{date} ×</button>) : <span className="holiday-tags-empty">点击日历选择日期，支持跨年、跨月选择。</span>}</div>
                    <span className="sr-only">方向键切换日期，空格或回车选择；在操作按钮上按向上方向键返回日历，日期不在 Tab 顺序中。</span>
                </div>
                <div className="holiday-edit">
                    <JuInput label="备注（选填）" labelHidden placeholder="备注（选填）" value={remark} disabled={saving} onChange={(e) => setRemark(e.target.value)} />
                    <JuButton variant="secondary" disabled={saving || !chosen.size} onClick={() => { setChosen(new Map()); setSourceOffDay(null); }}>清空</JuButton>
                    <JuButton disabled={saving || !snapshot || !!snapshot.manualError || !chosen.size} onClick={() => void apply()}>确认</JuButton>
                    <JuButton variant="secondary" disabled={saving} onClick={cancel}>取消</JuButton>
                </div>
            </>}
        </div>
        <JuDialog title={`日期调整记录 ${year} 年`} open={annualOpen} onOpenChange={setAnnualOpen} footer={<JuButton variant="secondary" onClick={() => setAnnualOpen(false)}>关闭</JuButton>}>
        <section className="holiday-annual" aria-label={`${year} 年日期调整`}>
            <JuScrollArea className="holiday-annual-content" tabIndex={0} label={`${year} 年日期调整列表`}>
            {annualError ? <p role="alert" className="holiday-error">{annualError}</p> : !yearSnapshot ? <p className="holiday-description">正在读取年度调整…</p> : <>
                {yearSnapshot.manualError && <p className="holiday-error">手动设置读取失败，列表可能不完整。</p>}
                {!yearSnapshot.hasAnnouncement && <p className="holiday-description">尚未获取该年度节假日数据，列表可能不完整。</p>}
                {adjustments.length ? <div className="holiday-table-wrap"><table className="holiday-annual-table"><thead><tr><th>日期</th><th>类型</th><th>调整原因</th><th>操作</th></tr></thead><tbody>
                    {adjustments.map((day) => <tr key={day.date}><td>{day.date}</td><td>{day.isOffDay ? "休息日" : "工作日"}</td><td>{(day.source === "official" && !day.isOffDay ? day.label.replace(/补班$/, "") : day.label) || "—"}</td><td>{day.isManual && <button type="button" className="holiday-restore" aria-label={`恢复 ${day.date}`} disabled={saving || !!yearSnapshot.manualError} onClick={() => void restore(day.date)}>恢复</button>}</td></tr>)}
                </tbody></table></div> : <p className="holiday-description">{yearSnapshot.hasAnnouncement && !yearSnapshot.manualError ? "本年度暂无调整日期。" : "当前没有已知的调整日期。"}</p>}
            </>}
            </JuScrollArea>
        </section>
        </JuDialog>
    </section>;
}
