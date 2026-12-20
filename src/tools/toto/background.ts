import { defineBackground, host } from "../../sdk/background/host";
import { archiveHistory } from "./archive";
import { importLegacyState } from "./legacy-import";
import { allHistory, finishItem, nextOrder, readActive, readHistory, writeActive } from "./storage";
import {
    normalizeSettings, normalizeWallTime, parseQuickEntry, shiftWall, validateContent,
    type ReviewKind, type TotoDailyReview, type TotoItem,
} from "./model";

type ReviewStatus = string | { state: "pending"; at: string };
type Reviews = Record<string, Partial<Record<ReviewKind, ReviewStatus>>>;

const reviewTimes = [
    ["work_start", "daily_review_start_time", "开始盘点"],
    ["work_end", "daily_review_end_time", "结束复盘"],
] as const;
const inFlight = new Set<string>();
const displayed = new Set<string>();
const reviewShown = new Set<string>();
const retryAt = new Map<string, number>();
let lastItems = "";

async function settings() {
    return normalizeSettings((await host.readConfig("settings")).values);
}

function ordered(items: TotoItem[]) {
    return [...items].sort((a, b) => {
        const left = a.planned_at ?? "~";
        const right = b.planned_at ?? "~";
        if (left === right) return a.created_order - b.created_order;
        return left < right ? -1 : 1;
    });
}

function requireItem(items: TotoItem[], id: unknown, original?: unknown) {
    const item = items.find(item => item.id === id);
    if (!item) throw new Error("事项不存在或已被外部修改。");
    if (original && typeof original === "object") {
        const before = original as TotoItem;
        if (before.content !== item.content || before.notes !== item.notes
            || before.planned_at !== item.planned_at || before.reminder_at !== item.reminder_at) {
            throw new Error("事项已在外部修改，请刷新后重新操作。");
        }
    }
    return item;
}

function inputString(value: unknown) {
    if (typeof value !== "string") throw new Error("ToTo 请求参数无效。");
    return value;
}

async function reviewSnapshot(items: TotoItem[], date: string, kind: ReviewKind): Promise<TotoDailyReview> {
    if (date !== host.now().local.slice(0, 10) || !reviewTimes.some(([id]) => id === kind)) {
        throw new Error("盘点参数无效。");
    }
    return {
        date, kind, activeItems: ordered(items),
        finishedItems: kind === "work_start" ? [] : (await readHistory()).items
            .filter(item => item.ended_at.startsWith(date) && item.end_status === "已完成")
            .sort((a, b) => b.ended_at.localeCompare(a.ended_at) || b.created_order - a.created_order),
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

async function request(method: string, data: unknown) {
    const payload = (data ?? {}) as Record<string, unknown>;
    if (method === "history") return allHistory();
    if (method === "preview") return parseQuickEntry(inputString(payload.input), host.now().local, Number((await settings()).default_remind_minutes));
    const active = await readActive();
    const { items, revision } = active;
    if (method === "items") return ordered(items);
    if (method === "dailyReview") return reviewSnapshot(items, inputString(payload.date), payload.kind as ReviewKind);
    const now = host.now().local;
    let value: TotoItem | undefined;
    let resolved: string | undefined;
    switch (method) {
        case "add":
        case "addQuick": {
            const minutes = Number((await settings()).default_remind_minutes);
            const planned = method === "addQuick" ? null : normalizeWallTime(payload.plannedAt);
            const parsed = method === "addQuick" ? parseQuickEntry(inputString(payload.input), now, minutes)
                : { content: validateContent(payload.content), plannedAt: planned, reminderAt: planned && shiftWall(planned, -minutes) };
            value = {
                id: host.uuid(), content: parsed.content, planned_at: parsed.plannedAt, reminder_at: parsed.reminderAt,
                created_at: now, created_order: await nextOrder(items), reminder_status: parsed.reminderAt ? "未提醒" : "无提醒",
                reminded_at: null, notes: method === "addQuick" ? "" : inputString(payload.notes),
            };
            items.push(value);
            break;
        }
        case "update":
        case "updateFull":
            value = requireItem(items, payload.id, payload.original);
            updateItem(value, payload, method === "update" ? Number((await settings()).default_remind_minutes) : null);
            break;
        case "finish": {
            const item = requireItem(items, payload.id, payload.original);
            if (typeof payload.completed !== "boolean") throw new Error("事项结束状态无效。");
            host.diagnostic(payload.completed ? "item.complete" : "item.cancel", items.length);
            const status = await finishItem(active, {
                ...item, notes: payload.note === undefined ? item.notes : inputString(payload.note),
                end_status: payload.completed ? "已完成" : "已取消", ended_at: now,
            });
            await reconcile();
            return status;
        }
        case "resolve": {
            const item = requireItem(items, payload.id);
            if (item.reminder_status !== "待确认" || !item.reminder_at || item.reminder_at !== payload.expected) {
                throw new Error("提醒状态已改变，请刷新事项。");
            }
            if (payload.snooze === true) {
                const minutes = Math.max(2, Math.floor(Number((await settings()).default_remind_minutes) / 2));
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
    await writeActive(items, revision);
    // The resolving window closes itself after the commit succeeds.
    if (resolved) displayed.delete(resolved);
    await reconcile();
    return value;
}

async function reconcile() {
    try {
        await synchronize();
    } catch (error) {
        host.warn(String(error));
        host.schedule("sync", host.now().timestamp + 5_000);
    }
}

async function synchronize() {
    const { items, revision } = await readActive();
    const config = await settings();
    const { local, timestamp } = host.now();
    const today = local.slice(0, 10);
    const deliveries: { id: string; window: string; key: string; title?: string; close?: boolean }[] = [];
    let dirty = revision === null;
    let next = host.localTimestamp(`${shiftWall(local, 1440).slice(0, 10)} 00:00:00`) ?? timestamp + 30_000;
    try {
        await archiveHistory(today.slice(0, 7));
    } catch (error) {
        host.warn(`ToTo 归档失败：${String(error)}`);
        next = Math.min(next, timestamp + 30_000);
    }
    for (const item of items) {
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
    if (dirty) await writeActive(items, revision);
    const snapshot = await host.readRuntime("reviews.json");
    const reviews: Reviews = JSON.parse(snapshot.text ?? "{}");
    let reviewsChanged = false;
    for (const date of Object.keys(reviews)) {
        if (date === today) continue;
        delete reviews[date];
        reviewsChanged = true;
    }
    let workday = true;
    if (config.daily_review_workdays === "1") {
        try {
            workday = await host.isWorkday(today);
        } catch (error) {
            workday = false;
            host.warn(String(error));
        }
    }
    const day = reviews[today] ?? {};
    for (const [kind, setting, title] of reviewTimes) {
        const time = config[setting];
        const key = `${kind}_${today}`;
        if (!workday) continue;
        if (!day[kind] && time) {
            if (time <= local.slice(11, 16)) {
                reviews[today] = day;
                day[kind] = { state: "pending", at: local };
                reviewsChanged = true;
            } else {
                const deadline = host.localTimestamp(`${today} ${time}:00`);
                if (deadline !== null && deadline > timestamp) next = Math.min(next, deadline);
            }
        }
        if (typeof day[kind] === "object" && day[kind]?.state === "pending") {
            if (reviewShown.has(key)) {
                day[kind] = local;
                reviewsChanged = true;
            } else {
                deliveries.push({ id: `review:${key}`, window: "daily-review", key, title });
            }
        }
    }
    if (reviewsChanged) await host.writeRuntime("reviews.json", JSON.stringify(reviews), snapshot.revision);
    for (const key of reviewShown) {
        if (!key.endsWith(today) || reviewTimes.some(([kind]) => key === `${kind}_${today}` && typeof day[kind] === "string")) {
            reviewShown.delete(key);
        }
    }

    const pending = new Set(items.filter(item => item.reminder_status === "待确认").map(item => item.id));
    for (const id of displayed) {
        if (!pending.has(id)) deliveries.push({ id: `close:${id}`, window: "reminder", key: id, close: true });
    }
    const serialized = JSON.stringify(items);
    if (serialized !== lastItems) {
        lastItems = serialized;
        host.emit("items-changed");
        host.emit("reminder-changed");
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

defineBackground(async event => {
    switch (event.type) {
        case "start":
            try { await host.watch(); } catch (error) { host.warn(`文件监听不可用，将使用周期检查：${String(error)}`); }
            await importLegacyState();
            await settings();
            return reconcile();
        case "files":
            host.emit("history-changed");
            return reconcile();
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
            return reconcile();
        }
        default: return reconcile();
    }
});
