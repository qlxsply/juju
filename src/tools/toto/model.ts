import manifest from "./manifest.json" with { type: "json" };
import declarations from "./config-declarations.json" with { type: "json" };
import { configDefault } from "../../sdk/config-defaults.ts";

export interface TotoItem {
    id: string;
    content: string;
    planned_at: string | null;
    reminder_at: string | null;
    created_at: string;
    created_order: number;
    reminder_status: string;
    reminded_at: string | null;
    notes: string;
}

export interface TotoHistoryItem extends Omit<TotoItem, "reminder_status" | "reminded_at"> {
    end_status: string;
    ended_at: string;
}

export type ReviewKind = "work_start" | "work_end";
export interface TotoDailyReview {
    kind: ReviewKind;
    date: string;
    activeItems: TotoItem[];
    finishedItems: TotoHistoryItem[];
}

export interface TotoQuickPreview {
    content: string;
    plannedAt: string | null;
    reminderAt: string | null;
}

export type TotoToolSettings = Record<string, string>;
const shortcutDefaults = manifest.shortcutSources[0].defaults;
const shortcutSource = manifest.shortcutSources[0];
export const totoFixedClose = Object.entries(shortcutSource.fixedDeclarations)
    .map(([value, entry]) => ({ value, ...entry })).find(entry => entry.id === "fixedClose")!;
export const totoShortcutLabels = shortcutSource.labels;
export function totoShortcuts(settings: TotoToolSettings) {
    return [
        ...Object.entries(shortcutSource.contexts).map(([id, contexts]) => ({
            id, contexts, owner: manifest.id, label: totoShortcutLabels[id as keyof typeof totoShortcutLabels],
            value: settings[id], scope: "window" as const,
        })),
        { ...totoFixedClose, owner: manifest.id, label: totoFixedClose.name, scope: "window" as const },
    ];
}
export const defaultTotoToolSettings: TotoToolSettings = {
    ...shortcutDefaults,
    default_remind_minutes: configDefault(declarations, "default_remind_minutes", "string"),
    daily_review_start_time: configDefault(declarations, "daily_review_start_time", "string"),
    daily_review_end_time: configDefault(declarations, "daily_review_end_time", "string"),
    daily_review_workdays: configDefault(declarations, "daily_review_workdays", "string"),
};

export function normalizeSettings(value: unknown): TotoToolSettings {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("ToTo 设置格式无效。");
    const input = value as Record<string, unknown>;
    const result = { ...defaultTotoToolSettings };
    for (const key of Object.keys(result)) {
        const setting = Object.hasOwn(input, key) ? input[key] : result[key];
        if (typeof setting !== "string") throw new Error(`ToTo 设置项 ${key} 格式无效。`);
        result[key] = setting;
        if (key.startsWith("shortcut_")) {
            const shortcut = setting.replace(/\s/g, "").toLowerCase();
            if (!shortcut || shortcut === "none") throw new Error("ToTo 窗口快捷键不能为空。");
        }
    }
    const minutes = result.default_remind_minutes;
    if (!/^\+?\d+$/.test(minutes) || !Number.isSafeInteger(Number(minutes))) {
        throw new Error("默认提醒提前分钟数必须为非负整数。");
    }
    result.default_remind_minutes = String(Number(minutes));
    for (const key of ["daily_review_start_time", "daily_review_end_time"]) {
        if (result[key] && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(result[key])) {
            throw new Error("每日盘点时间必须使用 HH:mm 格式。");
        }
    }
    if (!["0", "1"].includes(result.daily_review_workdays)) throw new Error("每日盘点工作日设置无效。");
    return result;
}

export function validateContent(input: unknown): string {
    if (typeof input !== "string" || !input.trim()) throw new Error("事项内容不能为空。");
    if (/[\r\n]/.test(input.trim())) throw new Error("事项内容不能包含换行。");
    return input.trim();
}

// UTC Date is used as a carrier for wall-clock fields; the host resolves time zone and DST.
function wallDate(value: string): Date {
    const date = new Date(`${value.replace(" ", "T")}Z`);
    if (!Number.isFinite(date.getTime())) throw new Error("计划日期或时间无效。");
    return date;
}

function formatWall(date: Date): string {
    if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 0 || date.getUTCFullYear() > 9999) {
        throw new Error("计划时间超出有效范围。");
    }
    return date.toISOString().slice(0, 19).replace("T", " ");
}

export function normalizeWallTime(input: unknown): string | null {
    if (input === null || input === undefined || input === "") return null;
    if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(input)) {
        throw new Error("计划日期或时间无效。");
    }
    const value = input.replace("T", " ") + (input.length === 16 ? ":00" : "");
    if (formatWall(wallDate(value)) !== value) throw new Error("计划日期或时间无效。");
    return value;
}

export function shiftWall(value: string, minutes: number): string {
    return formatWall(new Date(wallDate(value).getTime() + minutes * 60_000));
}

function clock(value: string): string {
    if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(value)) throw new Error("计划时间格式应为有效的 HHmm。");
    return `${value.slice(0, 2)}:${value.slice(2)}:00`;
}

function parsePlanned(input: string, now: string): string {
    const plus = /^(\++)(\d{4})$/.exec(input);
    if (plus) {
        const date = shiftWall(now, plus[1].length * 1440).slice(0, 10);
        return `${date} ${clock(plus[2])}`;
    }
    const week = /^(W+)([1-7]?)(\d{4})$/.exec(input);
    if (week) {
        const day = wallDate(now).getUTCDay() || 7;
        const target = week[2] ? Number(week[2]) : day;
        const date = shiftWall(now, (week[1].length * 7 + target - day) * 1440).slice(0, 10);
        return `${date} ${clock(week[3])}`;
    }
    const relative = /^(?:H(\+?\d+)(?:M(\+?\d+))?|M(\+?\d+))$/.exec(input);
    if (relative) {
        const minutes = Number(relative[1] ?? 0) * 60 + Number(relative[2] ?? relative[3] ?? 0);
        if (!Number.isSafeInteger(minutes) || minutes <= 0) throw new Error("相对时间必须大于零。");
        return shiftWall(now, minutes);
    }
    if (!/^(?:\d{4}|\d{6}|\d{8}|\d{12})$/.test(input)) throw new Error("计划时间格式无效。");
    const [year, month, day] = now.slice(0, 10).split("-");
    const datePart = input.slice(0, -4).padStart(8, `${year}${month}${day}`);
    return normalizeWallTime(`${datePart.slice(0, 4)}-${datePart.slice(4, 6)}-${datePart.slice(6)} ${clock(input.slice(-4))}`)!;
}

export function parseQuickEntry(input: string, localNow: string, defaultMinutes: number): TotoQuickPreview {
    const value = input.trimStart();
    const bracket = value.startsWith("[");
    const end = bracket ? value.lastIndexOf("]") : value.indexOf("@");
    if (bracket && end < 1) throw new Error("以 [ 开头的事项内容必须以 ] 结束。");
    const content = validateContent(value.slice(bracket ? 1 : 0, end === -1 ? undefined : end));
    const suffix = end === -1 ? "" : value.slice(end + Number(bracket)).trimStart();
    if (!suffix) return { content, plannedAt: null, reminderAt: null };
    if (!suffix.startsWith("@")) throw new Error("事项内容后的计划时间必须以 @ 开头。");
    const parts = suffix.slice(1).split("@").map(value => value.trim());
    if (parts.length > 2) throw new Error("快速新增最多只能包含计划时间和提前提醒分钟两个分段。");
    if (!parts[0]) throw new Error("计划时间不能为空。");
    const minutes = parts[1] ? Number(parts[1]) : defaultMinutes;
    if ((parts[1] && !/^\+?\d+$/.test(parts[1])) || !Number.isSafeInteger(minutes) || minutes < 0) {
        throw new Error("提醒提前分钟数必须为非负整数。");
    }
    const plannedAt = parsePlanned(parts[0].toUpperCase(), localNow);
    return { content, plannedAt, reminderAt: shiftWall(plannedAt, -minutes) };
}
