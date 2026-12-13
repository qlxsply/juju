import { databaseDefaults, ident, parseTable, qualified, viewDefinition, type TablePart } from "./ddl.ts";
import { labelKind, objectKey, type Snapshot } from "./model.ts";

export type DifferenceStatus = "same" | "changed" | "onlyA" | "onlyB";
export type Risk = "ready" | "review" | "blocked";
interface Property { name: string; before?: string; after?: string }
export interface Difference {
    id: string;
    label: string;
    status: DifferenceStatus;
    kind?: "table" | "view";
    notes: string[];
    before?: string;
    after?: string;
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

function tableChanges(before: ReturnType<typeof parseTable>, after: ReturnType<typeof parseTable>) {
    const key = (part: TablePart) => `${part.kind}:${part.name}`;
    const a = new Map(before.parts.map(part => [key(part), part]));
    const b = new Map(after.parts.map(part => [key(part), part]));
    const columns = after.parts.filter(part => part.kind === "column");
    const oldColumns = before.parts.filter(part => part.kind === "column").map(part => part.name);
    const sharedColumns = columns.filter(part => a.has(key(part))).map(part => part.name);
    const sharedSet = new Set(sharedColumns);
    const orderChanged = oldColumns.filter(name => sharedSet.has(name)).join("\0") !== sharedColumns.join("\0");
    const drops: string[] = [];
    const fields: string[] = [];
    const additions: string[] = [];
    const properties: Property[] = [...new Set([...a.keys(), ...b.keys()])].flatMap(id => {
        const left = a.get(id);
        const right = b.get(id);
        return left?.fingerprint === right?.fingerprint ? [] : [{ name: right?.name ?? left!.name, before: left?.sql, after: right?.sql }];
    });
    let risky = orderChanged;
    if (orderChanged) properties.push({ name: "列顺序", before: oldColumns.join("、"), after: columns.map(part => part.name).join("、") });
    for (const part of before.parts) {
        const next = b.get(key(part));
        if (next && (next.fingerprint === part.fingerprint || part.kind === "column")) continue;
        drops.push(dropPart(part));
        risky ||= part.kind !== "index" || /\bUNIQUE\b/i.test(part.sql);
    }
    for (const [index, part] of columns.entries()) {
        const old = a.get(key(part));
        if (!old || old.fingerprint !== part.fingerprint || orderChanged) {
            const position = index === 0 ? " FIRST" : ` AFTER ${ident(columns[index - 1].name)}`;
            fields.push(`${old ? "MODIFY COLUMN" : "ADD COLUMN"} ${part.sql}${position}`);
            risky ||= Boolean(old) || /\b(?:NOT NULL|AUTO_INCREMENT|GENERATED)\b/i.test(part.sql);
        }
    }
    for (const part of after.parts) {
        if (part.kind === "column" || a.get(key(part))?.fingerprint === part.fingerprint) continue;
        additions.push(`ADD ${part.sql}`);
        risky ||= part.kind !== "index" || /\bUNIQUE\b/i.test(part.sql);
    }
    let unsupported = "";
    if (before.fingerprint !== after.fingerprint) {
        properties.push({ name: "表选项", before: before.options, after: after.options });
        const oldOptions = optionKeys(before.options);
        const newOptions = optionKeys(after.options);
        if (!oldOptions || !newOptions || oldOptions.some(option => !newOptions.includes(option))) {
            unsupported = "无法用 ALTER TABLE 表达此表选项或分区变更。";
        } else if (after.options) additions.push(after.options);
        risky = true;
    }
    return { clauses: [...drops, ...fields, ...additions], risky, properties, unsupported };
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
    const database: Difference = { id: "database", label: "数据库默认属性", status: "same", notes: [],
        before: a.databaseDdl, after: b.databaseDdl };
    differences.push(database);
    try {
        const readDefaults = (input: Snapshot) => {
            if (!/^\w+$/.test(input.charset) || !/^\w+$/.test(input.collation)) throw new Error("数据库默认属性无效。");
            return { ...databaseDefaults(input.databaseDdl), charset: input.charset, collation: input.collation };
        };
        const left = readDefaults(a);
        const right = readDefaults(b);
        const keys = [["charset", "默认字符集"], ["collation", "默认排序规则"], ["encryption", "默认加密"]] as const;
        database.properties = keys.map(([key, name]) => ({ name, before: left[key], after: right[key] }));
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
            status: !right ? "onlyA" : !left ? "onlyB" : "same", notes: [], before: left?.ddl, after: right?.ddl };
        differences.push(row);
        try {
            if (!right) {
                row.notes.push("仅在 A 的选区中，删除。");
                add(row, "review", "B 未选入此对象，删除会移除现有定义。", `DROP ${kind} ${target};`, true);
            } else if (right.kind === "view") {
                const after = viewDefinition(right.ddl, right.server.sqlMode);
                const before = left && viewDefinition(left.ddl, left.server.sqlMode);
                if (before?.fingerprint === after.fingerprint && left?.charset === right.charset && left?.collation === right.collation) continue;
                if (left) {
                    row.status = "changed";
                    row.properties = [
                        { name: "定义属性", before: before?.attrs.trim(), after: after.attrs.trim() },
                        { name: "视图正文", before: before?.body.trim(), after: after.body.trim() },
                        { name: "创建字符集", before: left.charset, after: right.charset },
                        { name: "创建排序规则", before: left.collation, after: right.collation },
                    ].filter(item => item.before !== item.after);
                }
                add(row, "ready", "", `CREATE${left ? " OR REPLACE" : ""}${after.attrs}${target}${after.body};`);
            } else {
                const after = parseTable(right.ddl, right.server.sqlMode);
                if (!left) {
                    add(row, "ready", "", `CREATE TABLE ${target} (\n  ${after.parts.map(part => part.sql).join(",\n  ")}\n)${after.options ? ` ${after.options}` : ""};`);
                    continue;
                }
                const changed = tableChanges(parseTable(left.ddl, left.server.sqlMode), after);
                if (!changed.properties.length) continue;
                row.status = "changed";
                row.properties = changed.properties;
                if (changed.unsupported) failed(row, changed.unsupported);
                else add(row, changed.risky ? "review" : "ready", changed.risky ? "可能影响已有数据或写入约束。" : "",
                    `ALTER TABLE ${target}\n  ${changed.clauses.join(",\n  ")};`);
            }
        } catch (error) {
            if (left && right) row.status = "changed";
            failed(row, error);
        }
    }
    return { differences, steps: [...drops, ...steps] };
}

const commented = (value: string) => value.split(/\r\n|[\r\n]/).map(line => `-- ${line}`).join("\n");

export function renderPlan(comparison: Comparison, selected: Set<string>, schema: string, sources: string) {
    const statements: string[] = [];
    let executable = 0;
    for (const step of comparison.steps) {
        if (step.risk === "ready" || step.risk === "review" && selected.has(step.id)) {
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
