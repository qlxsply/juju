import { ident, parseTable, viewDefinition } from "./ddl.ts";
import type { ObjectDefinition } from "./model.ts";

export const sections = {
    basic: "基础属性", column: "字段", primary: "主键", index: "索引",
    foreign: "外键", check: "检查约束", query: "视图定义",
};
export type Section = keyof typeof sections;
export interface Property {
    group: Section;
    member?: string;
    name: string;
    before?: string;
    after?: string;
    details?: Property[];
}

type Value = string | boolean | null | undefined;
type Fields = Record<string, Value>;
const display = (value: Value) => typeof value === "boolean" ? (value ? "是" : "否")
    : value === null ? "NULL" : value === "" ? "（空字符串）" : value ?? "未采集";

function properties(group: Section, member: string | undefined, a?: Fields, b?: Fields): Property[] {
    return [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].map(name => ({
        group, member, name,
        before: a && (Object.hasOwn(a, name) ? display(a[name]) : "未设置"),
        after: b && (Object.hasOwn(b, name) ? display(b[name]) : "未设置"),
    }));
}

function members<T extends { name: string }>(group: Section, left: T[], right: T[],
    fields: (item: T, side: "a" | "b") => Fields): Property[] {
    const a = new Map(left.map(item => [item.name, item]));
    const b = new Map(right.map(item => [item.name, item]));
    const rows: Property[] = [];
    for (const member of new Set([...a.keys(), ...b.keys()])) {
        const first = a.get(member);
        const second = b.get(member);
        const details = properties(group, member, first && fields(first, "a"), second && fields(second, "b"));
        if (first && second) rows.push(...details);
        else rows.push({ group, member, name: first ? "删除" : "新增", before: details[0].before, after: details[0].after, details });
    }
    return rows;
}

export function objectProperties(left: ObjectDefinition, right: ObjectDefinition, schemaA: string, schemaB: string,
    tables?: { before: ReturnType<typeof parseTable>; after: ReturnType<typeof parseTable> } | null): Property[] {
    const a = left.columns ?? [];
    const b = right.columns ?? [];
    const columns = members("column", a, b, col => ({
        类型: col.type, 允许空值: col.nullable, 默认值: col.defaultValue === null ? null : JSON.stringify(col.defaultValue),
        字符集: col.charset === null ? "不适用" : col.charset, 排序规则: col.collation === null ? "不适用" : col.collation,
        附加属性: col.extra, 生成表达式: col.generationExpression ?? "", 注释: col.comment,
    }));
    const namesA = new Set(a.map(col => col.name));
    const namesB = new Set(b.map(col => col.name));
    const shared = (names: Set<string>, other: Set<string>) => [...names].filter(name => other.has(name)).map(ident).join(", ");
    const before = shared(namesA, namesB);
    const after = shared(namesB, namesA);
    if (before !== after) columns.push({ group: "column", name: "字段顺序", before, after });

    if (left.kind === "view") {
        const first = viewDefinition(left.ddl, left.server.sqlMode);
        const second = viewDefinition(right.ddl, right.server.sqlMode);
        return [
            ...properties("basic", undefined,
                { ...first.fields, 创建字符集: left.charset, 创建排序规则: left.collation },
                { ...second.fields, 创建字符集: right.charset, 创建排序规则: right.collation }),
            ...columns,
            { group: "query", name: "查询正文", before: first.query,
                after: first.fingerprint === second.fingerprint ? first.query : second.query },
        ];
    }
    const basic = (item: ObjectDefinition, parsed?: ReturnType<typeof parseTable>) => ({
        字符集: item.charset, 排序规则: item.collation, 存储引擎: item.engine, 行格式: item.rowFormat, 注释: item.comment,
        ...(tables === null ? {} : Object.fromEntries((parsed ?? parseTable(item.ddl, item.server.sqlMode)).extra)),
    });
    const indexes = (object: ObjectDefinition, primary: boolean) =>
        (object.indexes ?? []).filter(item => (item.name === "PRIMARY") === primary);
    const keys = (primary: boolean) => members(primary ? "primary" : "index", indexes(left, primary), indexes(right, primary), item => ({
        索引列: item.parts.map(part => part.column === null ? `(${part.expression})` : ident(part.column)).join(", "),
        前缀长度: item.parts.map(part => part.prefix ?? "—").join(", "),
        排序方向: item.parts.map(part => part.order ?? "—").join(", "),
        索引类型: item.type, 唯一: item.unique, 可见: item.visible, 注释: item.comment,
    }));
    return [
        ...properties("basic", undefined, basic(left, tables?.before), basic(right, tables?.after)),
        ...columns, ...keys(true), ...keys(false),
        ...members("foreign", left.foreignKeys ?? [], right.foreignKeys ?? [], (key, side) => ({
            组成列: key.columns.map(ident).join(", "),
            引用库: key.referencedSchema === (side === "a" ? schemaA : schemaB) ? "当前库" : ident(key.referencedSchema),
            引用表: key.referencedTable, 引用列: key.referencedColumns.map(ident).join(", "),
            更新规则: key.onUpdate, 删除规则: key.onDelete,
        })),
        ...members("check", left.checks ?? [], right.checks ?? [], check => ({ 检查表达式: check.clause, 启用: check.enforced })),
    ];
}
