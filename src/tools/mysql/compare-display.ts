import type { Property } from "./structure.ts";

export interface MemberRow {
    name: string;
    status: "same" | "changed" | "onlyA" | "onlyB";
    cells: Map<string, Property>;
}

// Filter whole members, not individual cells: a changed default still needs its type for context.
export function sectionDisplay(properties: Property[], onlyChanges: boolean) {
    const members = new Map<string, MemberRow>();
    const summary: Property[] = [];
    let total = 0;
    for (const item of properties) {
        const changed = item.before !== item.after;
        if (changed) total++;
        if (item.member === undefined) {
            if (!onlyChanges || changed) summary.push(item);
            continue;
        }
        let row = members.get(item.member);
        if (!row) {
            row = { name: item.member, status: "same", cells: new Map() };
            members.set(item.member, row);
        }
        if (item.details) row.status = item.before === undefined ? "onlyB" : "onlyA";
        else if (changed) row.status = "changed";
        for (const cell of item.details ?? [item]) row.cells.set(cell.name, cell);
    }
    const rows = [...members.values()].filter(row => !onlyChanges || row.status !== "same");
    return { rows, summary, total };
}
