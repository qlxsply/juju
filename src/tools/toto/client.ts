import { isDesktop, previewStore, openPreview, type TimeContext } from "../../sdk/windows/host";
import { Temporal } from "@js-temporal/polyfill";
import { saveToolConfig, toolClient } from "../../sdk/ui";
import type { Trace } from "../../sdk/diagnostics";
import manifest from "./manifest.json";
import declarations from "./config-declarations.json";
import { nextQuickInput, type NextPlan } from "./next-plan";
import {
    normalizeSettings, normalizeWallTime, parseQuickEntry, validateContent,
    type TotoDailyReview, type TotoHistoryItem, type TotoItem, type TotoToolSettings,
} from "./model";

export { defaultTotoToolSettings } from "./model";
export type { TotoItem, TotoHistoryItem, TotoToolSettings, TotoQuickPreview } from "./model";
const native = toolClient(manifest.id);
const itemsKey = "juju-toto-items";
const historyKey = "juju-toto-history";
const settingsKey = "juju-toto-settings-v1";

function browserList<T>(key: string): T[] {
    try { return JSON.parse(previewStore.get(key) ?? "[]") as T[]; }
    catch { return []; }
}

function writeBrowserItems(items: TotoItem[]) {
    previewStore.set(itemsKey, JSON.stringify(items));
}

export function loadTotoItems(): Promise<TotoItem[]> {
    return isDesktop() ? native.request("items") : Promise.resolve(browserList(itemsKey));
}

export function loadTotoHistory(): Promise<TotoHistoryItem[]> {
    return isDesktop() ? native.request("history") : Promise.resolve(browserList(historyKey));
}

export function loadTotoDailyReview(date: string, kind: string): Promise<TotoDailyReview> {
    return native.request("dailyReview", { date, kind });
}

export function openTotoHistoryWindow() {
    if (isDesktop()) return native.open("history");
    const { width, height } = manifest.windows.history;
    openPreview(manifest.id, "history", width, height);
    return Promise.resolve();
}

export function resolveTotoReminder(id: string, expected: string | null | undefined, snooze: boolean) {
    return native.request<void>("resolve", { id, expected, snooze });
}

function browserWallTime(context: TimeContext) {
    return Temporal.Instant.from(context.now).toZonedDateTimeISO(context.timeZone).toPlainDateTime()
        .toString({ smallestUnit: "second", roundingMode: "trunc" }).replace("T", " ");
}

export async function previewTotoQuickItem(input: string, context: TimeContext) {
    if (isDesktop()) return native.request<ReturnType<typeof parseQuickEntry>>("preview", { input });
    return parseQuickEntry(input, browserWallTime(context), await loadTotoDefaultRemindMinutes());
}

export async function addTotoQuickItem(input: string, context: TimeContext, trace?: Trace): Promise<TotoItem> {
    if (isDesktop()) return native.request("addQuick", { input }, trace);
    const parsed = await previewTotoQuickItem(input, context);
    const items = browserList<TotoItem>(itemsKey);
    const item: TotoItem = {
        id: crypto.randomUUID(), content: parsed.content, planned_at: parsed.plannedAt, reminder_at: parsed.reminderAt,
        created_at: browserWallTime(context), created_order: Math.max(0, ...items.map(row => row.created_order)) + 1,
        reminder_status: parsed.reminderAt ? "未提醒" : "无提醒", reminded_at: null, notes: "",
    };
    writeBrowserItems([...items, item]);
    return item;
}

export async function updateTotoItemFull(
    original: TotoItem, content: string, plannedAt: string | null, reminderAt: string | null, notes: string,
): Promise<TotoItem> {
    const { id } = original;
    if (isDesktop()) return native.request("updateFull", { id, original, content, plannedAt, reminderAt, notes });
    const items = browserList<TotoItem>(itemsKey);
    const existing = items.find(item => item.id === id);
    if (!existing) throw new Error("事项不存在或已被外部修改。");
    const reminder = normalizeWallTime(reminderAt);
    const changed = reminder !== existing.reminder_at;
    const updated = {
        ...existing, content: validateContent(content), notes, planned_at: normalizeWallTime(plannedAt),
        reminder_at: reminder, reminder_status: changed ? reminder ? "未提醒" : "无提醒" : existing.reminder_status,
        reminded_at: changed ? null : existing.reminded_at,
    };
    writeBrowserItems(items.map(item => item.id === id ? updated : item));
    return updated;
}

export async function addTotoNextItem(content: string, plan: NextPlan, context: TimeContext, trace?: Trace) {
    const input = nextQuickInput(content, plan);
    if (input) return addTotoQuickItem(input, context, trace);

    const added = await addTotoQuickItem(`[${content}]`, context, trace);
    try {
        return await updateTotoItemFull(added, content, plan.plannedAt, plan.reminderAt, "");
    } catch (reason) {
        throw new Error(`新事项已创建，请核对并编辑其计划和提醒时间。${String(reason)}`, { cause: reason });
    }
}

export async function finishTotoItemWithNote(original: TotoItem, completed: boolean, note: string, trace?: Trace): Promise<string> {
    const { id } = original;
    if (isDesktop()) return native.request("finish", { id, original, completed, note }, trace);
    const items = browserList<TotoItem>(itemsKey);
    const item = items.find(item => item.id === id);
    if (!item) throw new Error("事项不存在或已被外部修改。");
    const history = browserList<TotoHistoryItem>(historyKey);
    const saved = history.find(row => row.id === id);
    const status = saved?.end_status ?? (completed ? "已完成" : "已取消");
    if (!saved) {
        history.push({
            ...item, notes: note, end_status: status,
            ended_at: new Date().toISOString().slice(0, 19).replace("T", " "),
        });
        previewStore.set(historyKey, JSON.stringify(history));
    }
    writeBrowserItems(items.filter(row => row.id !== id));
    return status;
}

async function readNativeSettings() {
    const [config, shortcuts] = await Promise.all([native.readConfig("settings"), native.readConfig("shortcuts")]);
    return { config, shortcuts, settings: normalizeSettings({ ...config.values, ...shortcuts.values }) };
}
export async function loadTotoSettings(): Promise<TotoToolSettings> {
    if (isDesktop()) return (await readNativeSettings()).settings;
    return normalizeSettings(JSON.parse(previewStore.get(settingsKey) ?? "{}"));
}

export async function saveTotoSettings(settings: Partial<TotoToolSettings>): Promise<TotoToolSettings> {
    if (isDesktop()) {
        const snapshot = await readNativeSettings();
        const next = normalizeSettings({ ...snapshot.settings, ...settings });
        const values = Object.keys(settings).map(id => [id, next[id]] as const);
        const ordinary = Object.fromEntries(values.filter(([id]) => declarations.some(entry => entry.id === id)));
        const shortcuts = Object.fromEntries(values.filter(([id]) => Object.hasOwn(manifest.shortcutSources[0].defaults, id)));
        await saveToolConfig(native, snapshot.config, snapshot.shortcuts, ordinary, shortcuts);
        return next;
    }
    const next = normalizeSettings({ ...await loadTotoSettings(), ...settings });
    previewStore.set(settingsKey, JSON.stringify(next));
    return next;
}

async function loadTotoDefaultRemindMinutes() { return Number((await loadTotoSettings()).default_remind_minutes); }
