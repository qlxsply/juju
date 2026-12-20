import { host } from "../../sdk/background/host";
import { encodeActive, encodeHistory, parseActive, parseHistory } from "./csv";
import type { TotoHistoryItem, TotoItem } from "./model";

export const activeFile = "toto_ing.csv";
export const currentFile = "toto_end.csv";
export const isArchive = (name: string) => /^toto_end_\d{4}(0[1-9]|1[0-2])\.csv$/.test(name);
export const archiveFile = (month: string) => `toto_end_${month.replace("-", "")}.csv`;

export async function readActive() {
    const { text, revision } = await host.read(activeFile);
    return { items: text === null ? [] : parseActive(activeFile, text), revision };
}

export function writeActive(items: TotoItem[], revision: string | null) {
    return host.write(activeFile, encodeActive(items), revision);
}

export async function readHistory(name = currentFile) {
    const { text, revision } = await host.read(name);
    return { items: text === null ? [] : parseHistory(name, text), revision };
}

export function writeHistory(name: string, items: TotoHistoryItem[], revision: string | null) {
    return host.write(name, encodeHistory(items), revision);
}

async function* historyFiles(current?: Awaited<ReturnType<typeof readHistory>>) {
    yield current ?? await readHistory();
    for (const { name } of await host.listFiles()) {
        if (isArchive(name)) yield await readHistory(name);
    }
}

export async function allHistory() {
    const rows = new Map<string, TotoHistoryItem>();
    for await (const { items } of historyFiles()) {
        for (const row of items) rows.set(row.id.toLowerCase(), row);
    }
    return [...rows.values()].sort((a, b) =>
        b.ended_at.localeCompare(a.ended_at) || b.created_order - a.created_order);
}

export async function nextOrder(active: TotoItem[]) {
    let max = active.reduce((n, item) => Math.max(n, item.created_order), 0);
    for await (const { items } of historyFiles()) {
        for (const row of items) max = Math.max(max, row.created_order);
    }
    if (!Number.isSafeInteger(max + 1)) throw new Error("事项创建序号超出范围。");
    return max + 1;
}

// A retry may happen after the first successful history write has been archived.
export async function finishItem(active: Awaited<ReturnType<typeof readActive>>, item: TotoHistoryItem) {
    const current = await readHistory();
    const sameId = (row: TotoHistoryItem) => row.id.toLowerCase() === item.id.toLowerCase();
    let recorded: TotoHistoryItem | undefined;
    for await (const { items } of historyFiles(current)) {
        recorded = items.find(sameId);
        if (recorded) break;
    }
    if (!recorded) await writeHistory(currentFile, [...current.items, item], current.revision);
    host.diagnostic(recorded ? "history.duplicate" : "history.saved", recorded ? 0 : 1);
    try {
        await writeActive(active.items.filter(row => row.id !== item.id), active.revision);
        host.diagnostic("active.removed", active.items.length - 1);
    } catch (error) {
        host.diagnostic("active.removeFailed.historyPreserved");
        throw new Error(`历史记录已保存，进行中列表更新失败。请刷新后重试完成或取消，原历史记录会保留。${String(error)}`, { cause: error });
    }
    return (recorded ?? item).end_status;
}
