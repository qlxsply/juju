import "./JuRelativeTime.css";
import { useState, useSyncExternalStore } from "react";
import { formatRelativeDuration, type JuTimeLevel } from "./relative-time";

const levels: JuTimeLevel[] = ["normal", "reminder", "warning", "danger"];
const labels: Record<JuTimeLevel, string> = { normal: "正常", reminder: "提醒", warning: "警告", danger: "危险" };
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const tick = () => { now = Date.now(); listeners.forEach((listener) => listener()); };
function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
        tick();
        timer = setInterval(tick, 1000);
        window.addEventListener("focus", tick);
        document.addEventListener("visibilitychange", tick);
    }
    return () => {
        listeners.delete(listener);
        if (!listeners.size) {
            clearInterval(timer);
            window.removeEventListener("focus", tick);
            document.removeEventListener("visibilitychange", tick);
        }
    };
}

/** The caller supplies the instant and severity rule; positive differences are in the future. */
export function JuRelativeTime({ target, original, getLevel, relativeFrom = "reminder", display = "auto", resetKey, tabIndex = 0, targetLabel = "目标时间", now: fixedNow }: {
    target: number | null;
    original: string | null;
    getLevel: (differenceMs: number) => JuTimeLevel;
    relativeFrom?: JuTimeLevel;
    display?: "auto" | "absolute" | "relative";
    resetKey?: unknown;
    tabIndex?: 0 | -1;
    targetLabel?: string;
    now?: number;
}) {
    const clock = useSyncExternalStore(subscribe, () => now, () => now);
    const valid = target !== null && !!original && Number.isFinite(target);
    const difference = valid ? target - (fixedNow ?? clock) : 0;
    const level = valid ? getLevel(difference) : null;
    const [selection, setSelection] = useState<{ target: number | null; original: string | null; level: JuTimeLevel | null; resetKey: unknown; display: string; relativeFrom: JuTimeLevel; relative: boolean | null }>(
        { target, original, level, resetKey, display, relativeFrom, relative: null },
    );
    const changed = selection.target !== target || selection.original !== original || selection.level !== level
        || selection.resetKey !== resetKey || selection.display !== display || selection.relativeFrom !== relativeFrom;
    if (changed) setSelection({ target, original, level, resetKey, display, relativeFrom, relative: null });
    if (!valid || !level) return <span>{original || "—"}</span>;
    const automatic = display === "relative" || (display === "auto" && levels.indexOf(level) >= levels.indexOf(relativeFrom));
    const relative = changed ? automatic : selection.relative ?? automatic;
    const text = relative ? formatRelativeDuration(difference, targetLabel) : original;
    return <button type="button" className={`ju-relative-time ju-relative-time-${level}`} tabIndex={tabIndex}
        aria-label={`${labels[level]}：${text}，${targetLabel}：${original}。点击切换时间显示`}
        onClick={(event) => { event.stopPropagation(); setSelection({ target, original, level, resetKey, display, relativeFrom, relative: !relative }); }}
        onDoubleClick={(event) => event.stopPropagation()}>{text}</button>;
}
