import { Temporal } from "@js-temporal/polyfill";
import { normalizeWallTime, parseQuickEntry, shiftWall, type TotoItem } from "./model";

export const nextOptions = ["明日", "下周", "下月", "月末", "自定义"] as const;
export type NextOption = typeof nextOptions[number];

export interface NextPlan {
    plannedAt: string;
    reminderAt: string | null;
    quickInput: string | null;
}

export function displayPlanTime(value: string) {
    const day = Temporal.PlainDateTime.from(value).dayOfWeek;
    return `${value.slice(0, 10)} 周${"一二三四五六日"[day - 1]} ${value.slice(11, 16)}`;
}

function nextOccurrence(start: Temporal.PlainDateTime, now: Temporal.PlainDateTime, option: NextOption) {
    if (option === "明日" || option === "下周") {
        const step = option === "明日" ? 1 : 7;
        const days = start.toPlainDate().until(now.toPlainDate()).days;
        const candidate = start.add({ days: Math.max(1, Math.ceil(days / step)) * step });
        return Temporal.PlainDateTime.compare(candidate, now) > 0 ? candidate : candidate.add({ days: step });
    }
    const months = Math.max(1, (now.year - start.year) * 12 + now.month - start.month);
    const inMonth = (offset: number) => {
        const candidate = start.add({ months: offset });
        return option === "月末" ? candidate.with({ day: candidate.daysInMonth }) : candidate;
    };
    const candidate = inMonth(months);
    return Temporal.PlainDateTime.compare(candidate, now) > 0 ? candidate : inMonth(months + 1);
}

export function makeNextPlan(item: TotoItem, option: NextOption, input: string, now: string, defaultMinutes: number): NextPlan {
    if (!item.planned_at) throw new Error("没有计划时间的事项无法续排。");
    const content = `[${item.content}]`;
    if (option === "自定义") {
        const suffix = input.trim().replace(/^@/, "");
        if (/[[\]]/.test(suffix)) throw new Error("只需输入计划时间和提前提醒分钟。");
        const quickInput = `${content}@${suffix}`;
        const { plannedAt, reminderAt } = parseQuickEntry(quickInput, now, defaultMinutes);
        if (!plannedAt || plannedAt <= now) throw new Error("下一次计划时间必须晚于当前时间。");
        return { plannedAt, reminderAt, quickInput };
    }
    const start = Temporal.PlainDateTime.from(item.planned_at);
    const next = nextOccurrence(start, Temporal.PlainDateTime.from(now), option);
    const plannedAt = normalizeWallTime(next.toString({ smallestUnit: "second" }));
    if (!plannedAt) throw new Error("无法计算下一次计划时间。");
    if (!item.reminder_at) return { plannedAt, reminderAt: null, quickInput: null };
    const seconds = Temporal.PlainDateTime.from(item.reminder_at).until(start, { largestUnit: "second" }).seconds;
    const minutes = seconds < 0 ? defaultMinutes : seconds / 60;
    const reminderAt = shiftWall(plannedAt, -minutes);
    const stamp = plannedAt.slice(0, 16).replace(/\D/g, "");
    const quickInput = next.second === 0 && Number.isInteger(minutes) ? `${content}@${stamp}@${minutes}` : null;
    return { plannedAt, reminderAt, quickInput };
}
