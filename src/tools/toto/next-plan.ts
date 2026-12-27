import { Temporal } from "@js-temporal/polyfill";
import { normalizeWallTime, parseQuickEntry, type TotoItem } from "./model";

export const nextOptions = ["明日", "下周", "下月", "月末", "自定义"] as const;
export type NextOption = typeof nextOptions[number];

export interface NextPlan {
    plannedAt: string;
    reminderAt: string | null;
}

export function displayPlanTime(value: string) {
    const day = Temporal.PlainDateTime.from(value).dayOfWeek;
    return `${value.slice(0, 10)} 周${"一二三四五六日"[day - 1]} ${value.slice(11, 16)}`;
}

function nextOccurrence(start: Temporal.PlainDateTime, now: Temporal.PlainDateTime, option: Exclude<NextOption, "自定义">) {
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

function wallTime(value: Temporal.PlainDateTime) {
    const normalized = normalizeWallTime(value.toString({ smallestUnit: "second" }));
    if (!normalized) throw new Error("无法计算下一次计划时间。");
    return normalized;
}

export function makeNextPlan(item: TotoItem, option: NextOption, input: string, now: string, defaultMinutes: number): NextPlan {
    if (!item.planned_at) throw new Error("没有计划时间的事项无法续排。");
    if (option === "自定义") {
        const suffix = input.trim().replace(/^@/, "");
        if (/[[\]]/.test(suffix)) throw new Error("只需输入计划时间和提前提醒分钟。");
        const quickInput = `[${item.content}]@${suffix}`;
        const { plannedAt, reminderAt } = parseQuickEntry(quickInput, now, defaultMinutes);
        if (!plannedAt || plannedAt <= now) throw new Error("下一次计划时间必须晚于当前时间。");
        return { plannedAt, reminderAt };
    }
    const start = Temporal.PlainDateTime.from(item.planned_at);
    const next = nextOccurrence(start, Temporal.PlainDateTime.from(now), option);
    const plannedAt = wallTime(next);
    if (!item.reminder_at) return { plannedAt, reminderAt: null };
    const lead = Temporal.PlainDateTime.from(item.reminder_at).until(start);
    const reminderAt = wallTime(next.subtract(lead.sign < 0 ? { minutes: defaultMinutes } : lead));
    return { plannedAt, reminderAt };
}

export function nextQuickInput(content: string, plan: NextPlan): string | null {
    if (!plan.reminderAt || !plan.plannedAt.endsWith(":00") || !plan.reminderAt.endsWith(":00")) return null;
    const minutes = Temporal.PlainDateTime.from(plan.reminderAt).until(plan.plannedAt, { largestUnit: "minute" }).minutes;
    const stamp = plan.plannedAt.slice(0, 16).replace(/\D/g, "");
    return `[${content}]@${stamp}@${minutes}`;
}
