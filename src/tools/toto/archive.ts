import { archiveFile, currentFile, readHistory, writeHistory } from "./storage";
import type { TotoHistoryItem } from "./model";

export function partitionHistory(items: TotoHistoryItem[], month: string) {
    const files = new Map<string, TotoHistoryItem[]>([[currentFile, []]]);
    for (const item of items) {
        const ended = item.ended_at.slice(0, 7);
        const name = ended < month ? archiveFile(ended) : currentFile;
        if (!files.has(name)) files.set(name, []);
        files.get(name)!.push(item);
    }
    return files;
}

export async function archiveHistory(month: string) {
    const current = await readHistory();
    const groups = partitionHistory(current.items, month);
    if (current.revision !== null && groups.size === 1) return;
    // Commit every destination first. A partial run leaves the source intact.
    for (const [name, moved] of groups) {
        if (name === currentFile) continue;
        const archive = await readHistory(name);
        const existing = new Map(archive.items.map(item => [item.id.toLowerCase(), item]));
        const additions = moved.filter(item => {
            const saved = existing.get(item.id.toLowerCase());
            if (saved && JSON.stringify(saved) !== JSON.stringify(item)) {
                throw new Error(`${name} 中已有同 ID 但内容不同的事项，已保留原文件。`);
            }
            return !saved;
        });
        if (additions.length) await writeHistory(name, archive.items.concat(additions), archive.revision);
    }
    await writeHistory(currentFile, groups.get(currentFile)!, current.revision);
}
