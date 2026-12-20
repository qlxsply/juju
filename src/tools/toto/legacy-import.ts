import { host } from "../../sdk/background/host";
import { partitionHistory } from "./archive";
import { encodeActive, encodeHistory, parseActive, parseHistory } from "./csv";
import type { TotoHistoryItem, TotoItem } from "./model";
import { activeFile, currentFile, isArchive } from "./storage";

const marker = "csv-import.json";

// Only the short-lived JSON release needs conversion. Leave its source intact as a backup.
export async function importLegacyState() {
    const files = await host.listFiles();
    if (!files.some(file => file.name === "state.json")) return;
    const progress = await host.readRuntime(marker);
    const pending = progress.text === null ? null : JSON.parse(progress.text);
    if (pending?.done) return;
    if (!pending && files.some(({ name }) => name === activeFile || name === currentFile || isArchive(name))) return;

    const source = await host.read("state.json");
    if (source.text === null || (pending && source.revision !== pending.source)) {
        throw new Error("转换期间 state.json 已变更，未覆盖 CSV。");
    }
    const data = JSON.parse(source.text) as {
        version: number; items: TotoItem[]; history: Record<string, TotoHistoryItem[]>;
        scheduledPopups: Record<string, unknown>;
    };
    if (data?.version !== 1 || !Array.isArray(data.items) || !data.history || Array.isArray(data.history)
        || typeof data.history !== "object" || !Object.values(data.history).every(Array.isArray)) {
        throw new Error("ToTo state.json 数据格式无效。");
    }
    const month = pending?.month ?? host.now().local.slice(0, 7);
    const active = encodeActive(data.items);
    parseActive(activeFile, active);
    const history = parseHistory("state.json", encodeHistory(Object.values(data.history).flat()));
    const outputs = new Map([[activeFile, active]]);
    for (const [name, rows] of partitionHistory(history, month)) outputs.set(name, encodeHistory(rows));

    // Older builds wrote a BOM. Ignore only that prefix when resuming an import.
    const revision = progress.revision ?? await host.writeRuntime(marker,
        JSON.stringify({ source: source.revision, month }), null);
    for (const [name, text] of outputs) {
        const current = await host.read(name);
        if (current.text === null) await host.write(name, text, null);
        else if (current.text.replace(/^\uFEFF/, "") !== text) throw new Error(`${name} 已在转换期间修改，未覆盖原文件。`);
    }
    if (data.scheduledPopups && (await host.readRuntime("reviews.json")).text === null) {
        await host.writeRuntime("reviews.json", JSON.stringify(data.scheduledPopups), null);
    }
    await host.writeRuntime(marker, JSON.stringify({ done: true }), revision);
}
