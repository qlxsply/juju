import { openMysqlReader, type MysqlMetadataRequest, type MysqlProfile, type MysqlReaderOptions } from "../../sdk/mysql";
import { objectKey, type Identity, type ObjectDefinition, type Server, type Snapshot } from "./model";
import { columnDefinitions, foreignKeyDefinitions, indexDefinitions, text } from "./metadata";
import { stableDefinition } from "./ddl";

type Reader = Awaited<ReturnType<typeof openMysqlReader>>;
export type Selection = "all" | string[];
export interface LiveChoice {
    profile: string;
    schema: string;
    schemas: string[];
    objects: Identity[] | null;
    selected: Selection;
}
export function emptyLive(): LiveChoice {
    return { profile: "", schema: "", schemas: [], objects: null, selected: [] };
}

async function withReader<T>(profile: MysqlReaderOptions, signal: AbortSignal, run: (reader: Reader) => Promise<T>) {
    const reader = await openMysqlReader(profile, signal);
    try {
        return await run(reader);
    } finally {
        await reader.close();
    }
}

async function pages(reader: Reader, request: Extract<MysqlMetadataRequest, { after?: string }>) {
    const rows: unknown[][] = [];
    let after: string | undefined;
    do {
        const page = await reader.read({ ...request, after });
        if (page.next !== undefined && (page.next === after || page.rows.length === 0)) {
            throw new Error("MySQL 元数据分页未向前推进。");
        }
        rows.push(...page.rows);
        after = page.next;
    } while (after !== undefined);
    return rows;
}

async function objects(reader: Reader, schema: string): Promise<Identity[]> {
    return (await pages(reader, { kind: "objects", schema })).map(row => ({
        name: text(row[0]), kind: row[1] === "VIEW" ? "view" : "table",
        comment: row[1] === "VIEW" && row[2] === "VIEW" ? "" : text(row[2] ?? ""),
    }));
}

async function readServer(reader: Reader): Promise<Server> {
    const settings = (await reader.read({ kind: "server" })).rows[0] ?? [];
    const server = { version: text(settings[0]), caseMode: Number(settings[1]), sqlMode: text(settings[2]), id: text(settings[3]) };
    if (![0, 1, 2].includes(server.caseMode)) {
        throw new Error(`数据库表名大小写设置无效：lower_case_table_names=${server.caseMode}`);
    }
    return server;
}

export function testConnection(profile: MysqlReaderOptions, signal: AbortSignal) {
    return withReader(profile, signal, async reader => {
        const version = text((await reader.read({ kind: "version" })).rows[0]?.[0]);
        const tls = text((await reader.read({ kind: "tlsVersion" })).rows[0]?.[1]);
        return `MySQL ${version} · ${tls || "未加密"}`;
    });
}

export function listSchemas(profile: MysqlProfile, signal: AbortSignal) {
    return withReader(profile, signal, async reader => {
        return (await pages(reader, { kind: "schemas" })).map(row => text(row[0]));
    });
}

export function listObjects(profile: MysqlProfile, schema: string, signal: AbortSignal) {
    return withReader(profile, signal, reader => objects(reader, schema));
}

async function definition(reader: Reader, schema: string, object: Identity, defaults: Pick<Snapshot, "charset" | "collation">) {
    const result = await reader.read({ kind: "object", schema, name: object.name, object: object.kind });
    const row = result.rows[0] ?? [];
    const column = object.kind === "view" ? "create view" : "create table";
    const find = (name: string) => row[result.columns.findIndex(column => column.toLowerCase() === name)];
    const ddl = text(find(column));
    if (!ddl.trim()) throw new Error(`${object.name} 的定义为空。`);
    const target = { schema, name: object.name };
    const props = (await reader.read({ kind: "objectProperties", ...target })).rows[0];
    const view = object.kind === "view";
    if (props?.[0] !== (view ? "VIEW" : "BASE TABLE")) throw new Error("对象已不存在或类型已变化。");
    const charset = text((view ? props[4] : props[2]) ?? defaults.charset);
    const collation = text((view ? props[5] : props[3]) ?? defaults.collation);
    const columns = columnDefinitions(await pages(reader, { kind: "columns", ...target }), charset, collation);
    const common = { ddl, charset, collation, columns, comment: text(props[1] ?? "") };
    if (view) return common;
    const indexes = indexDefinitions(await pages(reader, { kind: "indexes", ...target }));
    const foreignKeys = foreignKeyDefinitions(await pages(reader, { kind: "foreignKeys", ...target }));
    const checks = (await pages(reader, { kind: "checks", ...target })).map(([, , name, clause, enforced]) =>
        ({ name: text(name), clause: text(clause), enforced: enforced === "YES" }));
    return { ...common, engine: text(props[6]), rowFormat: text(props[7]), indexes, foreignKeys, checks };
}

export function capture(
    profile: MysqlProfile, schema: string, selection: Selection, signal: AbortSignal,
    progress: (done: number, total: number) => void, backup = false,
) {
    return withReader(profile, signal, async reader => {
        const startedAt = new Date().toISOString();
        const server = await readServer(reader);
        const readDb = async () => {
            const databaseDdl = text((await reader.read({ kind: "database", schema })).rows[0]?.[1]);
            const defaults = (await reader.read({ kind: "databaseDefaults", schema })).rows[0] ?? [];
            return { databaseDdl, charset: text(defaults[0]), collation: text(defaults[1]) };
        };
        const database = await readDb();
        const inventory = backup || selection === "all" ? await objects(reader, schema) : [];
        const keys = new Set(selection === "all" ? inventory.map(objectKey) : selection);
        const selected: Identity[] = backup || selection === "all"
            ? inventory.filter(object => keys.has(objectKey(object)))
            : [...keys].map(key => ({ kind: key.startsWith("table:") ? "table" : "view", name: key.slice(key.indexOf(":") + 1) }));
        if (keys.size !== selected.length) throw new Error("有已选择的对象不再可见，请刷新候选列表。");
        const result: ObjectDefinition[] = [];
        const total = selected.length * (backup ? 2 : 1);
        progress(0, total);
        for (const object of selected) {
            try {
                const attributes = await definition(reader, schema, object, database);
                result.push({
                    ...object, ...attributes,
                    capturedAt: new Date().toISOString(), server,
                });
            } catch (error) {
                signal.throwIfAborted();
                throw new Error(`无法读取「${schema}.${object.name}」：${String(error)}`, { cause: error });
            }
            progress(result.length, total);
        }
        for (const [index, object] of (backup ? result : []).entries()) {
            const latest = await definition(reader, schema, object, database);
            const { ddl, ...attributes } = latest;
            // Only normalize a changed snapshot for the concurrency check (AUTO_INCREMENT can advance).
            if ((ddl !== object.ddl && stableDefinition(ddl, object.kind, server.sqlMode) !== stableDefinition(object.ddl, object.kind, server.sqlMode))
                || Object.entries(attributes).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(object[key as keyof ObjectDefinition]))) {
                throw new Error(`采集时对象「${object.name}」发生变化，请重试。`);
            }
            progress(selected.length + index + 1, total);
        }
        if (backup && (JSON.stringify(database) !== JSON.stringify(await readDb())
            || inventory.map(objectKey).join("\0") !== (await objects(reader, schema)).map(objectKey).join("\0"))) {
            throw new Error("采集时库定义或对象清单发生变化，请重试。");
        }
        return {
            schema, ...database, server, source: profile.name, sourceId: profile.config.id, startedAt, completedAt: new Date().toISOString(),
            complete: backup && selected.length === inventory.length, objects: result,
        } satisfies Snapshot;
    });
}
