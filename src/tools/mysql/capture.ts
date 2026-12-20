import { openMysqlSession } from "../../sdk/database/mysql";
import type { MetadataReader as Reader } from "../../sdk/database/metadata";
import type { ConnectionInput, MysqlProfile } from "./profiles";
import { connectionOptions } from "./storage";
import { objectKey, type Identity, type ObjectDefinition, type Snapshot } from "./model";
import { columnDefinitions, foreignKeyDefinitions, indexDefinitions } from "./metadata";
import { stableDefinition } from "./ddl";

export type Selection = "all" | string[];

async function withReader<T>(profile: ConnectionInput, signal: AbortSignal, run: (reader: Reader) => Promise<T>) {
    const session = await openMysqlSession(await connectionOptions(profile), signal);
    try {
        return await run(session.metadata);
    } finally {
        await session.close();
    }
}

async function objects(reader: Reader, schema: string): Promise<Identity[]> {
    return (await reader.objects(schema)).map(row =>
        row.kind === "view" && row.comment === "VIEW" ? { ...row, comment: "" } : row);
}

export function testConnection(profile: ConnectionInput, signal: AbortSignal) {
    return withReader(profile, signal, async reader => {
        const version = await reader.version();
        const tls = await reader.tlsVersion();
        return `MySQL ${version} · ${tls || "未加密"}`;
    });
}

export function listSchemas(profile: MysqlProfile, signal: AbortSignal) {
    return withReader(profile, signal, reader => reader.schemas());
}

export function listObjects(profile: MysqlProfile, schema: string, signal: AbortSignal) {
    return withReader(profile, signal, reader => objects(reader, schema));
}

async function definition(reader: Reader, schema: string, object: Identity, defaults: Pick<Snapshot, "charset" | "collation">, backup: boolean) {
    const target = { schema, name: object.name };
    const ddl = await reader.ddl(target, object.kind);
    if (!ddl.trim()) throw new Error(`${object.name} 的定义为空。`);
    const props = await reader.properties(target);
    if (props.kind !== object.kind) throw new Error("对象已不存在或类型已变化。");
    const charset = props.charset ?? defaults.charset;
    const collation = props.collation ?? defaults.collation;
    const columns = columnDefinitions(await reader.columns(target), charset, collation);
    const common = { ddl, charset, collation, columns, comment: props.comment };
    if (props.kind === "view") return common;
    if (!props.engine || !props.rowFormat) throw new Error("表属性不完整。");
    const indexes = indexDefinitions(await reader.indexes(target));
    const table = { ...common, engine: props.engine, rowFormat: props.rowFormat, indexes };
    if (!backup) return table;
    const foreignKeys = foreignKeyDefinitions(await reader.foreignKeys(target));
    const checks = await reader.checks(target);
    return { ...table, foreignKeys, checks };
}

export function capture(
    profile: MysqlProfile, schema: string, selection: Selection, signal: AbortSignal,
    progress: (done: number, total: number) => void, backup = false,
) {
    return withReader(profile, signal, async reader => {
        const startedAt = new Date().toISOString();
        const server = await reader.server();
        const readDb = () => reader.database(schema);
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
                const attributes = await definition(reader, schema, object, database, backup);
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
            const latest = await definition(reader, schema, object, database, true);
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
