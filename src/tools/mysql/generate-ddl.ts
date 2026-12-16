import { columnSql, ident, parseTable, qualified, viewDefinition, type TablePart } from "./ddl.ts";
import { selectedGroups, validateChanges, type ChangeGroup, type ChangeSet } from "./changes.ts";
import type { ObjectDefinition } from "./model.ts";

const partKey = (part: TablePart) => `${part.kind}:${part.name}`;
const safeWord = (value?: string) => {
    if (!value || !/^\w+$/.test(value)) throw new Error("缺少有效的目标属性值。");
    return value;
};

function tableOption(name: string, object: ObjectDefinition) {
    switch (name) {
        case "字符集": return `DEFAULT CHARACTER SET = ${safeWord(object.charset)}`;
        case "排序规则": return `COLLATE = ${safeWord(object.collation)}`;
        case "存储引擎": return `ENGINE = ${safeWord(object.engine)}`;
        case "行格式": return `ROW_FORMAT = ${safeWord(object.rowFormat)}`;
        case "注释": {
            const text = object.comment ?? "";
            const escaped = object.server.sqlMode.includes("NO_BACKSLASH_ESCAPES") ? text : text.replaceAll("\\", "\\\\");
            return `COMMENT = '${escaped.replaceAll("'", "''")}'`;
        }
        default: throw new Error(`不支持的属性：${name}`);
    }
}

function databaseSql({ items, row }: ChangeGroup, schema: string) {
    const options = items.map(item => {
        const value = row.properties?.find(p => p.name === item.name)?.after;
        if (item.name === "默认字符集") return `CHARACTER SET ${safeWord(value)}`;
        if (item.name === "默认排序规则") return `COLLATE ${safeWord(value)}`;
        if (item.name === "默认加密" && value && /^'[NY]'$/i.test(value)) return `ENCRYPTION ${value}`;
        throw new Error("数据库默认属性无效。");
    });
    return `ALTER DATABASE ${ident(schema)} ${options.join(" ")};`;
}

function createTable(target: string, object: ObjectDefinition) {
    const { parts, standard } = parseTable(object.ddl, object.server.sqlMode);
    const definitions = parts.filter(p => p.kind === "column" || p.kind === "primary" || p.kind === "index");
    const options = [...standard].map(([key, value]) => `${key === "CHARSET" ? "DEFAULT CHARSET" : key}=${value}`);
    return `CREATE TABLE ${target} (\n  ${definitions.map(p => p.sql).join(",\n  ")}\n)${options.length ? ` ${options.join(" ")}` : ""};`;
}

function alterTable(target: string, left: ObjectDefinition, right: ObjectDefinition, items: ChangeGroup["items"]) {
    const before = parseTable(left.ddl, left.server.sqlMode);
    const after = parseTable(right.ddl, right.server.sqlMode);
    const a = new Map(before.parts.map(part => [partKey(part), part]));
    const b = new Map(after.parts.map(part => [partKey(part), part]));
    const modified = new Set(items.filter(i => i.member !== undefined).map(i => `${i.group}:${i.member}`));
    const reorder = items.some(i => i.group === "column" && i.member === undefined);
    const drops: string[] = [];
    const fields: string[] = [];
    const additions: string[] = [];
    for (const key of modified) {
        const old = a.get(key);
        const next = b.get(key);
        if (old?.fingerprint === next?.fingerprint) {
            const source = left.columns?.find(c => c.name === old?.name);
            const dest = right.columns?.find(c => c.name === next?.name);
            if (old?.kind !== "column" || !dest?.collation || source?.collation === dest.collation) {
                throw new Error(`原始定义不足以生成「${next?.name ?? key}」的变更。`);
            }
        }
        if (old?.kind === "primary") drops.push("DROP PRIMARY KEY");
        if (old?.kind === "index") drops.push(`DROP INDEX ${ident(old.name)}`);
        if (old?.kind === "column" && !next) fields.push(`DROP COLUMN ${ident(old.name)}`);
        if (next?.kind === "primary" || next?.kind === "index") additions.push(`ADD ${next.sql}`);
    }
    // Position only relative to columns that will actually exist. For order-only
    // changes use A's definition so unchecked type/default changes stay out.
    let previous: string | undefined;
    for (const part of after.parts) {
        if (part.kind !== "column") continue;
        const old = a.get(partKey(part));
        const picked = modified.has(partKey(part));
        if (!old && !picked) continue;
        if (picked || reorder) {
            const source = picked ? right : left;
            const column = source.columns?.find(c => c.name === part.name);
            const sql = columnSql(picked ? part.sql : old!.sql, source.server.sqlMode, column?.charset, column?.collation);
            const position = old && !reorder ? "" : previous === undefined ? " FIRST" : ` AFTER ${ident(previous)}`;
            fields.push(`${old ? "MODIFY" : "ADD"} COLUMN ${sql}${position}`);
        }
        previous = part.name;
    }
    const options = items.filter(i => i.group === "basic").map(i => tableOption(i.name, right));
    const clauses = [...drops, ...fields, ...additions, ...options];
    if (!clauses.length) throw new Error("找不到所选变更的定义。");
    return `ALTER TABLE ${target}\n  ${clauses.join(",\n  ")};`;
}

function statement(group: ChangeGroup, schema: string) {
    const { row, left, right, items } = group;
    if (!row.kind) return databaseSql(group, schema);
    const target = qualified(schema, row.objectName!);
    if (!right) return `DROP ${row.kind.toUpperCase()} ${target};`;
    if (right.kind === "view") {
        const view = viewDefinition(right.ddl, right.server.sqlMode);
        return `CREATE${left ? " OR REPLACE" : ""}${view.attrs}${target}${view.body};`;
    }
    return left ? alterTable(target, left, right, items) : createTable(target, right);
}

export function generateDdl(all: ChangeSet, selected: Set<string>, schema: string) {
    if (!schema.trim() || [...schema].length > 64 || schema.includes("\0")) throw new Error("请输入有效的执行库名称。");
    const groups = selectedGroups(all, selected);
    if (!groups.length) throw new Error("请至少选择一项变更。");
    const issues = validateChanges(groups, all);
    if (issues.size) throw new Error(issues.values().next().value);
    const rank = ({ row }: ChangeGroup) => row.status === "onlyA" ? 0 : !row.kind ? 1 : row.kind === "table" ? 2 : 3;
    const statements = groups.sort((a, b) => rank(a) - rank(b)).map(group => {
        try { return statement(group, schema); }
        catch (error) { throw new Error(`${group.row.label}：${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
    });
    return [`USE ${ident(schema)};`, ...statements].join("\n\n") + "\n";
}
