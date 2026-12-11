import { defineBackground, host } from "../../sdk/background";
import {
    normalizeSettings, normalizeWallTime, parseQuickEntry, shiftWall, validateContent,
    type ReviewKind, type TotoDailyReview, type TotoHistoryItem, type TotoItem,
} from "./model";

type ReviewStatus = string | { state: "pending"; at: string };
interface Records {
    version: 1;
    items: TotoItem[];
    history: Record<string, TotoHistoryItem[]>;
    scheduledPopups: Record<string, Partial<Record<ReviewKind, ReviewStatus>>>;
    lastOrder: number;
}

const stateFile = "state.json";
const reviewTimes = [
    ["work_start", "daily_review_start_time", "开始盘点"],
    ["work_end", "daily_review_end_time", "结束复盘"],
] as const;
const inFlight = new Set<string>();
const displayed = new Set<string>();
const reviewShown = new Set<string>();
const retryAt = new Map<string, number>();
let lastItems = "";
let lastSettings = "";

function read() {
    const snapshot = host.read(stateFile);
    const records: Records = snapshot.text === null
        ? { version: 1, items: [], history: {}, scheduledPopups: {}, lastOrder: 0 }
        : JSON.parse(snapshot.text) as Records;
    if (records?.version !== 1 || !Array.isArray(records.items) || !records.history || Array.isArray(records.history)
        || !records.scheduledPopups || Array.isArray(records.scheduledPopups)
        || !Number.isSafeInteger(records.lastOrder) || records.lastOrder < 0) {
        throw new Error("ToTo 数据文件格式无效。");
    }
    return { records, revision: snapshot.revision };
}

function write(records: Records, revision: string | null) {
    host.write(stateFile, `${JSON.stringify(records, null, 2)}\n`, revision);
}

function settings() {
    const { text } = host.read("settings.json");
    return normalizeSettings(text === null ? {} : JSON.parse(text));
}

function ordered(items: TotoItem[]) {
    return [...items].sort((a, b) => {
        const left = a.planned_at ?? "~";
        const right = b.planned_at ?? "~";
        if (left === right) return a.created_order - b.created_order;
        return left < right ? -1 : 1;
    });
}

function history(records: Records) {
    return Object.values(records.history).flat().sort((a, b) =>
        b.ended_at.localeCompare(a.ended_at) || b.created_order - a.created_order);
}

function requireItem(records: Records, id: unknown) {
    const item = records.items.find(item => item.id === id);
    if (!item) throw new Error("事项不存在或已被外部修改。");
    return item;
}

function inputString(value: unknown) {
    if (typeof value !== "string") throw new Error("ToTo 请求参数无效。");
    return value;
}

function reviewSnapshot(records: Records, date: string, kind: ReviewKind): TotoDailyReview {
    if (date !== host.now().local.slice(0, 10) || !reviewTimes.some(([id]) => id === kind)) {
        throw new Error("盘点参数无效。");
    }
    return {
        date, kind, activeItems: ordered(records.items),
        finishedItems: history(records).filter(item => item.ended_at.startsWith(date) && item.end_status === "已完成"),
    };
}

function updateItem(item: TotoItem, payload: Record<string, unknown>, minutes: number | null) {
    const planned = normalizeWallTime(payload.plannedAt);
    const reminder = minutes === null ? normalizeWallTime(payload.reminderAt) : planned && shiftWall(planned, -minutes);
    item.content = validateContent(payload.content);
    item.notes = inputString(payload.notes);
    item.planned_at = planned;
    if (reminder !== item.reminder_at) {
        item.reminder_at = reminder;
        item.reminder_status = reminder ? "未提醒" : "无提醒";
        item.reminded_at = null;
    }
}

function request(method: string, data: unknown) {
    const payload = (data ?? {}) as Record<string, unknown>;
    const { records, revision } = read();
    switch (method) {
        case "items": return ordered(records.items);
        case "history": return history(records);
        case "dailyReview": return reviewSnapshot(records, inputString(payload.date), payload.kind as ReviewKind);
        case "preview": return parseQuickEntry(inputString(payload.input), host.now().local, Number(settings().default_remind_minutes));
    }
    const now = host.now().local;
    let value: TotoItem | undefined;
    let resolved: string | undefined;
    switch (method) {
        case "add":
        case "addQuick": {
            const minutes = Number(settings().default_remind_minutes);
            const planned = method === "addQuick" ? null : normalizeWallTime(payload.plannedAt);
            const parsed = method === "addQuick" ? parseQuickEntry(inputString(payload.input), now, minutes)
                : { content: validateContent(payload.content), plannedAt: planned, reminderAt: planned && shiftWall(planned, -minutes) };
            value = {
                id: host.uuid(), content: parsed.content, planned_at: parsed.plannedAt, reminder_at: parsed.reminderAt,
                created_at: now, created_order: ++records.lastOrder, reminder_status: parsed.reminderAt ? "未提醒" : "无提醒",
                reminded_at: null, notes: method === "addQuick" ? "" : inputString(payload.notes),
            };
            records.items.push(value);
            break;
        }
        case "update":
        case "updateFull":
            value = requireItem(records, payload.id);
            updateItem(value, payload, method === "update" ? Number(settings().default_remind_minutes) : null);
            break;
        case "finish": {
            const item = requireItem(records, payload.id);
            if (typeof payload.completed !== "boolean") throw new Error("事项结束状态无效。");
            const month = now.slice(0, 7);
            (records.history[month] ??= []).push({
                ...item, notes: payload.note === undefined ? item.notes : inputString(payload.note),
                end_status: payload.completed ? "已完成" : "已取消", ended_at: now,
            });
            records.items = records.items.filter(row => row.id !== item.id);
            break;
        }
        case "resolve": {
            const item = requireItem(records, payload.id);
            if (item.reminder_status !== "待确认" || !item.reminder_at || item.reminder_at !== payload.expected) {
                throw new Error("提醒状态已改变，请刷新事项。");
            }
            if (payload.snooze === true) {
                const minutes = Math.max(2, Math.floor(Number(settings().default_remind_minutes) / 2));
                item.reminder_at = shiftWall(`${now.slice(0, 16)}:00`, minutes);
                item.reminder_status = "未提醒";
                item.reminded_at = null;
            } else {
                item.reminder_status = "已提醒";
            }
            resolved = item.id;
            break;
        }
        default: throw new Error("未知 ToTo 操作。");
    }
    write(records, revision);
    // The resolving window closes itself after the commit succeeds.
    if (resolved) displayed.delete(resolved);
    reconcile();
    return value;
}

function reconcile() {
    try {
        synchronize();
    } catch (error) {
        host.warn(String(error));
        host.schedule("sync", host.now().timestamp + 5_000);
    }
}

function synchronize() {
    const { records, revision } = read();
    const config = settings();
    const { local, timestamp } = host.now();
    const today = local.slice(0, 10);
    const deliveries: { id: string; window: string; key: string; title?: string; close?: boolean }[] = [];
    let dirty = revision === null;
    let next = host.localTimestamp(`${shiftWall(local, 1440).slice(0, 10)} 00:00:00`) ?? timestamp + 30_000;
    for (const item of records.items) {
        if (item.reminder_status === "未提醒" && item.reminder_at) {
            if (item.reminder_at <= local) {
                item.reminder_status = "待确认";
                item.reminded_at = local;
                dirty = true;
            } else {
                const deadline = host.localTimestamp(item.reminder_at);
                if (deadline !== null && deadline > timestamp) next = Math.min(next, deadline);
            }
        }
        if (item.reminder_status === "待确认" && item.reminder_at && !displayed.has(item.id)) {
            deliveries.push({ id: `item:${item.id}`, window: "reminder", key: item.id });
        }
    }
    for (const date of Object.keys(records.scheduledPopups)) {
        if (date === today) continue;
        delete records.scheduledPopups[date];
        dirty = true;
    }
    let workday = true;
    if (config.daily_review_workdays === "1") {
        try {
            workday = host.isWorkday(today);
        } catch (error) {
            workday = false;
            host.warn(String(error));
        }
    }
    const day = records.scheduledPopups[today] ?? {};
    for (const [kind, setting, title] of reviewTimes) {
        const time = config[setting];
        const key = `${kind}_${today}`;
        if (!workday) continue;
        if (!day[kind] && time) {
            if (time <= local.slice(11, 16)) {
                records.scheduledPopups[today] = day;
                day[kind] = { state: "pending", at: local };
                dirty = true;
            } else {
                const deadline = host.localTimestamp(`${today} ${time}:00`);
                if (deadline !== null && deadline > timestamp) next = Math.min(next, deadline);
            }
        }
        if (typeof day[kind] === "object" && day[kind]?.state === "pending") {
            if (reviewShown.has(key)) {
                day[kind] = local;
                dirty = true;
            } else {
                deliveries.push({ id: `review:${key}`, window: "daily-review", key, title });
            }
        }
    }
    if (dirty) write(records, revision);
    for (const key of reviewShown) {
        if (!key.endsWith(today) || reviewTimes.some(([kind]) => key === `${kind}_${today}` && typeof day[kind] === "string")) {
            reviewShown.delete(key);
        }
    }

    const pending = new Set(records.items.filter(item => item.reminder_status === "待确认").map(item => item.id));
    for (const id of displayed) {
        if (!pending.has(id)) deliveries.push({ id: `close:${id}`, window: "reminder", key: id, close: true });
    }
    const items = JSON.stringify(records.items);
    if (items !== lastItems) {
        lastItems = items;
        host.emit("items-changed");
        host.emit("reminder-changed");
    }
    const settingsKey = JSON.stringify(config);
    if (settingsKey !== lastSettings) {
        lastSettings = settingsKey;
        host.emit("settings-changed", config);
    }
    for (const id of retryAt.keys()) {
        if (!deliveries.some(delivery => delivery.id === id)) retryAt.delete(id);
    }
    for (const { id, window, key, title, close } of deliveries) {
        if (inFlight.has(id)) continue;
        const retry = retryAt.get(id) ?? 0;
        if (retry > timestamp) {
            next = Math.min(next, retry);
            continue;
        }
        try {
            if (close) host.closeWindow(id, window, key);
            else host.openWindow(id, window, key, title);
            inFlight.add(id);
        } catch {
            next = Math.min(next, timestamp + 5_000);
        }
    }
    host.schedule("sync", next);
}

defineBackground(event => {
    switch (event.type) {
        case "start":
            try { host.watch(); } catch (error) { host.warn(`文件监听不可用，将使用周期检查：${String(error)}`); }
            read();
            settings();
            reconcile();
            return;
        case "stop": return;
        case "request": return request(event.method, event.data);
        case "window": {
            inFlight.delete(event.id);
            const [kind, key] = event.id.split(":");
            if (event.error) {
                retryAt.set(event.id, host.now().timestamp + 30_000);
                host.warn(event.error);
            } else if (kind === "item") {
                displayed.add(key);
            } else if (kind === "review") {
                reviewShown.add(key);
            } else if (kind === "close") {
                displayed.delete(key);
            }
            reconcile();
            return;
        }
        default: reconcile();
    }
});
