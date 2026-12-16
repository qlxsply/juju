import { databaseDefaults, parseTable, viewDefinition } from "./ddl.ts";
import { labelKind, objectKey, type Snapshot } from "./model.ts";
import { objectProperties, type Property } from "./structure.ts";

export const statuses = { changed: "修改", onlyB: "新增", onlyA: "删除", same: "相同" };
export interface Difference {
    id: string;
    label: string;
    status: keyof typeof statuses;
    kind?: "table" | "view";
    notes: string[];
    objectName?: string;
    incomplete?: boolean;
    properties?: Property[];
}
export interface Comparison { differences: Difference[] }

function defaults(input: Snapshot) {
    if (!/^\w+$/.test(input.charset) || !/^\w+$/.test(input.collation)) throw new Error("数据库默认属性无效。");
    return { encryption: databaseDefaults(input.databaseDdl).encryption ?? "'N'", charset: input.charset, collation: input.collation };
}

function failed(row: Difference, error: unknown) {
    row.incomplete = true;
    if (row.status === "same") row.status = "changed";
    row.notes.push(error instanceof Error ? error.message : String(error));
}

export function compareSnapshots(a: Snapshot, b: Snapshot): Comparison {
    const database: Difference = { id: "database", label: "数据库默认属性", status: "same", notes: [] };
    const differences = [database];
    try {
        const left = defaults(a);
        const right = defaults(b);
        const keys = [["charset", "默认字符集"], ["collation", "默认排序规则"], ["encryption", "默认加密"]] as const;
        database.properties = keys.map(([key, name]) => ({ group: "basic", name, before: left[key], after: right[key] }));
        if (database.properties.some(item => item.before !== item.after)) database.status = "changed";
    } catch (error) {
        failed(database, error);
    }

    const first = new Map(a.objects.map(object => [objectKey(object), object]));
    const second = new Map(b.objects.map(object => [objectKey(object), object]));
    for (const key of new Set([...first.keys(), ...second.keys()])) {
        const left = first.get(key);
        const right = second.get(key);
        const object = (right ?? left)!;
        const row: Difference = { id: `object:${key}`, label: `${labelKind(object.kind)} ${object.name}`, kind: object.kind,
            status: !right ? "onlyA" : !left ? "onlyB" : "same", notes: [], objectName: object.name };
        differences.push(row);
        if (!right) continue;
        try {
            if (!left) {
                const parse = right.kind === "view" ? viewDefinition : parseTable;
                parse(right.ddl, right.server.sqlMode);
                continue;
            }
            row.properties = objectProperties(left, right).filter(item => item.before !== item.after);
            if (row.properties.length) row.status = "changed";
        } catch (error) {
            failed(row, error);
            if (left && left.kind === "table") {
                row.properties = objectProperties(left, right, true).filter(item => item.before !== item.after);
            }
        }
    }
    return { differences };
}
