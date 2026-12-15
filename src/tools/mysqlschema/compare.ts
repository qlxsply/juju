import { databaseDefaults, ident, parseTable, qualified, viewDefinition, type TablePart } from "./ddl.ts";
import { labelKind, objectKey, type Snapshot } from "./model.ts";
import { objectProperties, type Property } from "./structure.ts";

export type DifferenceStatus = "same" | "changed" | "onlyA" | "onlyB";
export const statuses = { changed: "修改", onlyB: "新增", onlyA: "删除", same: "相同" };
export type Risk = "ready" | "review" | "blocked";
export interface Difference {
    id: string;
    label: string;
    status: DifferenceStatus;
    kind?: "table" | "view";
    notes: string[];
    objectName?: string;
    incomplete?: boolean;
    properties?: Property[];
}
export interface Step { id: string; label: string; risk: Risk; reason: string; sql: string }
export interface Comparison { differences: Difference[]; steps: Step[] }
export interface CompareOptions { schema: string; generate?: boolean }

function dropPart(part: TablePart) {
    if (part.kind === "primary") return "DROP PRIMARY KEY";
    const type = { column: "COLUMN", index: "INDEX", foreign: "FOREIGN KEY", check: "CHECK" }[part.kind];
    return `DROP ${type} ${ident(part.name)}`;
}

function optionKeys(sql: string) {
    const option = /^(?:(?:ENGINE|DEFAULT CHARSET|COLLATE|ROW_FORMAT|KEY_BLOCK_SIZE|COMPRESSION|ENCRYPTION)\s*=\s*(?:[a-z0-9_]+|'(?:''|\\.|[^'\\])*')|COMMENT\s*=\s*'(?:''|\\.|[^'\\])*')\s*/i;
    const keys: string[] = [];
    while (sql) {
        const part = option.exec(sql);
        if (!part) return null;
        keys.push(part[0].slice(0, part[0].indexOf("=")).trim().toUpperCase());
        sql = sql.slice(part[0].length);
    }
    return keys;
}

function tableChanges(before: ReturnType<typeof parseTable>, after: ReturnType<typeof parseTable>, properties: Property[]) {
    const key = (part: TablePart) => `${part.kind}:${part.name}`;
    const a = new Map(before.parts.map(part => [key(part), part]));
    const b = new Map(after.parts.map(part => [key(part), part]));
    const columns = after.parts.filter(part => part.kind === "column");
    const orderChanged = properties.some(item => item.name === "字段顺序");
    const modified = new Set(properties.filter(item => item.member).map(item => `${item.group}:${item.member}`));
    const drops: string[] = [];
    const fields: string[] = [];
    const additions: string[] = [];
    let unsupported = "";
    for (const id of modified) {
        if (a.get(id)?.fingerprint === b.get(id)?.fingerprint) {
            unsupported = "结构属性发生变化，但原始定义不足以生成对应的变更。";
        }
    }
    let risky = orderChanged;
    for (const part of before.parts) {
        const next = b.get(key(part));
        if (!modified.has(key(part)) || (next && part.kind === "column")) continue;
        drops.push(dropPart(part));
        risky ||= part.kind !== "index" || /\bUNIQUE\b/i.test(part.sql);
    }
    for (const [index, part] of columns.entries()) {
        const old = a.get(key(part));
        if (modified.has(key(part)) || orderChanged) {
            const position = index === 0 ? " FIRST" : ` AFTER ${ident(columns[index - 1].name)}`;
            fields.push(`${old ? "MODIFY COLUMN" : "ADD COLUMN"} ${part.sql}${position}`);
            risky ||= Boolean(old) || /\b(?:NOT NULL|AUTO_INCREMENT|GENERATED)\b/i.test(part.sql);
        }
    }
    for (const part of after.parts) {
        if (part.kind === "column" || !modified.has(key(part))) continue;
        additions.push(`ADD ${part.sql}`);
        risky ||= part.kind !== "index" || /\bUNIQUE\b/i.test(part.sql);
    }
    if (properties.some(item => item.group === "basic")) {
        const oldOptions = optionKeys(before.options);
        const newOptions = optionKeys(after.options);
        if (before.fingerprint === after.fingerprint || !oldOptions || !newOptions || oldOptions.some(option => !newOptions.includes(option))) {
            unsupported = "无法用 ALTER TABLE 表达此表选项或分区变更。";
        } else if (after.options) additions.push(after.options);
        risky = true;
    }
    return { clauses: [...drops, ...fields, ...additions], risky, unsupported };
}

export function compareSnapshots(a: Snapshot, b: Snapshot, { schema, generate = true }: CompareOptions): Comparison {
    const differences: Difference[] = [];
    const steps: Step[] = [];
    const drops: Step[] = [];
    const add = (row: Difference, risk: Risk, reason: string, sql = "", drop = false) => {
        if (generate) (drop ? drops : steps).push({ id: row.id, label: row.label, risk, reason, sql });
    };
    const failed = (row: Difference, error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        row.notes.push(reason);
        add(row, "blocked", reason);
    };
    const database: Difference = { id: "database", label: "数据库默认属性", status: "same", notes: [] };
    differences.push(database);
    try {
        const readDefaults = (input: Snapshot) => {
            if (!/^\w+$/.test(input.charset) || !/^\w+$/.test(input.collation)) throw new Error("数据库默认属性无效。");
            return { encryption: databaseDefaults(input.databaseDdl).encryption ?? "'N'", charset: input.charset, collation: input.collation };
        };
        const left = readDefaults(a);
        const right = readDefaults(b);
        const keys = [["charset", "默认字符集"], ["collation", "默认排序规则"], ["encryption", "默认加密"]] as const;
        database.properties = keys.map(([key, name]) => ({ group: "basic", name, before: left[key], after: right[key] }));
        if (keys.some(([key]) => left[key] !== right[key])) {
            database.status = "changed";
            const clauses = [`CHARACTER SET ${right.charset}`, `COLLATE ${right.collation}`];
            if (left.encryption !== right.encryption) clauses.push(`ENCRYPTION ${right.encryption ?? "'N'"}`);
            add(database, "review", "修改库的默认属性。", `ALTER DATABASE ${ident(schema)} ${clauses.join(" ")};`);
        }
    } catch (error) {
        database.status = "changed";
        failed(database, error);
    }

    const first = new Map(a.objects.map(object => [objectKey(object), object]));
    const second = new Map(b.objects.map(object => [objectKey(object), object]));
    for (const key of new Set([...first.keys(), ...second.keys()])) {
        const left = first.get(key);
        const right = second.get(key);
        const object = (right ?? left)!;
        const target = qualified(schema, object.name);
        const kind = object.kind.toUpperCase();
        const row: Difference = { id: `object:${key}`, label: `${labelKind(object.kind)} ${object.name}`, kind: object.kind,
            status: !right ? "onlyA" : !left ? "onlyB" : "same", notes: [], objectName: object.name };
        differences.push(row);
        try {
            if (!right) {
                add(row, "review", "B 未选入此对象，删除会移除现有定义。", `DROP ${kind} ${target};`, true);
            } else if (right.kind === "view") {
                const after = viewDefinition(right.ddl, right.server.sqlMode);
                if (left) {
                    row.properties = objectProperties(left, right, a.schema, b.schema).filter(item => item.before !== item.after);
                    if (!row.properties.length) continue;
                    row.status = "changed";
                }
                add(row, "ready", "", `CREATE${left ? " OR REPLACE" : ""}${after.attrs}${target}${after.body};`);
            } else {
                if (!left) {
                    const after = parseTable(right.ddl, right.server.sqlMode);
                    add(row, "ready", "", `CREATE TABLE ${target} (\n  ${after.parts.map(part => part.sql).join(",\n  ")}\n)${after.options ? ` ${after.options}` : ""};`);
                    continue;
                }
                const before = parseTable(left.ddl, left.server.sqlMode);
                const after = parseTable(right.ddl, right.server.sqlMode);
                row.properties = objectProperties(left, right, a.schema, b.schema, { before, after }).filter(item => item.before !== item.after);
                if (!row.properties.length) continue;
                row.status = "changed";
                const changed = tableChanges(before, after, row.properties);
                if (changed.unsupported || !changed.clauses.length) failed(row, changed.unsupported || "无法生成对应变更。");
                else add(row, changed.risky ? "review" : "ready", changed.risky ? "可能影响已有数据或写入约束。" : "",
                    `ALTER TABLE ${target}\n  ${changed.clauses.join(",\n  ")};`);
            }
        } catch (error) {
            if (left && right) row.status = "changed";
            row.incomplete = true;
            if (left && right && left.kind === "table") {
                row.properties = objectProperties(left, right, a.schema, b.schema, null).filter(item => item.before !== item.after);
            }
            failed(row, error);
        }
    }
    return { differences, steps: [...drops, ...steps] };
}

const commented = (value: string) => value.split(/\r\n|[\r\n]/).map(line => `-- ${line}`).join("\n");

export function renderPlan(comparison: Comparison, selected: Set<string>, schema: string, sources: string, excluded = new Set<string>()) {
    const statements: string[] = [];
    let executable = 0;
    for (const step of comparison.steps) {
        if (step.risk === "ready" && !excluded.has(step.id) || step.risk === "review" && selected.has(step.id)) {
            executable++;
            statements.push(`${commented(step.label)}\n${step.sql}`);
        } else {
            statements.push(commented([step.label, step.reason, step.sql].filter(Boolean).join("\n")));
        }
    }
    const omitted = comparison.steps.length - executable;
    const title = commented(`MySQL Schema：A → B，执行库：${schema}\n${sources}${omitted ? `\n${omitted} 个步骤未纳入。` : ""}`);
    return { text: [title, `USE ${ident(schema)};`, ...statements].join("\n\n") + "\n", executable, omitted };
}
