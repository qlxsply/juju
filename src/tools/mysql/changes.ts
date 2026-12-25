import type { Comparison, Difference } from "./compare.ts";
import { objectKey, type ObjectDefinition, type Snapshot } from "./model.ts";
import type { Property, Section } from "./structure.ts";
import { expressionColumns } from "./ddl.ts";

export interface Change {
    id: string;
    group: Section | "object";
    name: string;
    member?: string;
}
export interface ChangeGroup {
    row: Difference;
    left?: ObjectDefinition;
    right?: ObjectDefinition;
    items: Change[];
}
export type ChangeSet = Map<string, ChangeGroup>;
const tableOptions = ["字符集", "排序规则", "存储引擎", "行格式", "注释"];
export const compareOnly = (row: Difference, item: Property) =>
    row.kind === "table" && item.group === "basic" && !tableOptions.includes(item.name);

function changeSelectionKey(row: Difference, item: Property) {
    const optionName = item.member === undefined ? item.name : null;
    return JSON.stringify([row.id, item.group, item.member, optionName]);
}

function changesFor(row: Difference): Change[] {
    if (row.incomplete || row.status === "same") return [];
    if (row.kind === "view" || row.status !== "changed") return [{ id: row.id, group: "object", name: row.label }];
    const changes = new Map<string, Change>();
    for (const item of row.properties ?? []) {
        if (item.before === item.after || compareOnly(row, item)) continue;
        const id = changeSelectionKey(row, item);
        changes.set(id, { id, group: item.group, member: item.member, name: item.member ?? item.name });
    }
    return [...changes.values()];
}

export function changeSet({ comparison, a, b }: { comparison: Comparison; a: Snapshot; b: Snapshot }): ChangeSet {
    const index = (snapshot: Snapshot) => new Map(snapshot.objects.map(item => [`object:${objectKey(item)}`, item]));
    const first = index(a);
    const second = index(b);
    return new Map(comparison.differences.map(row => [row.id, {
        row, left: first.get(row.id), right: second.get(row.id), items: changesFor(row),
    }]));
}

export function selectedGroups(groups: ChangeSet, selected: Set<string>) {
    return [...groups.values()].map(group => ({ ...group, items: group.items.filter(item => selected.has(item.id)) }))
        .filter(group => group.items.length);
}

export function validateChanges(groups: ChangeGroup[], all: ChangeSet) {
    const issues = new Map<string, string>();
    const selected = new Set(groups.map(group => group.row.id));
    for (const { row, items, left, right } of groups) {
        const warn = (item: Change, reason: string) => issues.set(item.id, `${row.label} · ${item.name}：${reason}`);
        if (row.status === "onlyB") {
            const other = `object:${row.kind === "table" ? "view" : "table"}:${row.objectName}`;
            if (all.get(other)?.left && !selected.has(other)) warn(items[0], "请同时选择删除同名的原对象。");
        }
        if (row.status !== "changed" || row.kind === "view") continue;
        const basic = items.filter(item => item.group === "basic");
        const charset = basic.find(item => item.name.endsWith("字符集"));
        const collation = basic.find(item => item.name.endsWith("排序规则"));
        const charsetChanged = row.properties?.some(p => p.group === "basic" && p.name.endsWith("字符集") && p.before !== p.after);
        const collationChanged = row.properties?.some(p => p.group === "basic" && p.name.endsWith("排序规则") && p.before !== p.after);
        if (charsetChanged && collationChanged && Boolean(charset) !== Boolean(collation)) {
            warn((charset ?? collation)!, "更换字符集时请同时选择对应的排序规则。");
        }
        if (!left || !right) continue;
        const fields = new Map(items.filter(i => i.group === "column" && i.member !== undefined).map(i => [i.name, i]));
        const keys = new Map(items.filter(i => i.group === "primary" || i.group === "index").map(i => [i.name, i]));
        if (!fields.size && !keys.size) continue;
        const merge = <T extends { name: string }>(a: T[] = [], b: T[] = [], picked: Map<string, Change>) =>
            [...a.filter(item => !picked.has(item.name)), ...b.filter(item => picked.has(item.name))];
        const columns = merge(left.columns, right.columns, fields);
        const indexes = merge(left.indexes, right.indexes, keys);
        const names = new Map(columns.map(column => [column.name, column]));
        const allNames = new Set([...(left.columns ?? []), ...(right.columns ?? [])].map(column => column.name));
        function requireField(name: string, owner: string, item?: Change) {
            if (names.has(name)) return;
            const change = fields.get(name) ?? item;
            if (change) warn(change, `${owner}依赖字段「${name}」，请同时调整相关变更。`);
        }
        for (const index of indexes) {
            for (const part of index.parts) {
                const source = keys.has(index.name) ? right : left;
                const refs = part.column != null ? [part.column] : expressionColumns(part.expression ?? "", allNames, source.server.sqlMode);
                for (const name of refs) requireField(name, `索引「${index.name}」`, keys.get(index.name));
                if (index.name === "PRIMARY" && part.column && names.get(part.column)?.nullable) {
                    warn(keys.get(index.name) ?? fields.get(part.column) ?? items[0], `主键字段「${part.column}」不能允许空值。`);
                }
            }
        }
        let autoIncrement: string | undefined;
        for (const column of columns) {
            if (column.generationExpression) {
                const source = fields.has(column.name) ? right : left;
                for (const name of expressionColumns(column.generationExpression, allNames, source.server.sqlMode)) {
                    requireField(name, `生成列「${column.name}」`, fields.get(column.name));
                }
            }
            if (!/\bauto_increment\b/i.test(column.extra)) continue;
            if (autoIncrement) {
                warn(fields.get(column.name) ?? items[0], `不能同时保留两个自增字段「${autoIncrement}」和「${column.name}」。`);
            }
            autoIncrement = column.name;
            if (!indexes.some(index => index.parts[0]?.column === column.name)) {
                warn(fields.get(column.name) ?? keys.values().next().value ?? items[0], `自增字段「${column.name}」需要以它为首列的索引。`);
            }
        }
        if (left.columns?.length && !columns.length) warn(items[0], "至少保留一个字段。");
    }
    return issues;
}
