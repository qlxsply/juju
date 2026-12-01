/** Return registered tools in saved order, appending newly registered tools. */
export function reconcileToolOrder<T extends { id: string }>(catalog: readonly T[], order: readonly string[]): T[] {
    const available = new Map(catalog.map((tool) => [tool.id, tool]));
    const result: T[] = [];
    for (const id of order) {
        const tool = available.get(id);
        if (!tool) continue;
        result.push(tool);
        available.delete(id);
    }
    return [...result, ...available.values()];
}

/** Reorder known IDs without discarding settings belonging to absent tools. */
export function updateToolOrder(saved: readonly string[], visible: readonly string[]): string[] {
    const known = new Set(visible);
    const seen = new Set<string>();
    let next = 0;
    const result: string[] = [];
    for (const id of saved) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (known.has(id)) {
            if (next < visible.length) result.push(visible[next++]);
        } else result.push(id);
    }
    return [...result, ...visible.slice(next)];
}
