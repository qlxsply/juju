import { useEffect, useMemo, useRef, useState } from "react";
import { toolCloseCoordinator } from "../../services/tool-close";
import { useOperation } from "../../sdk/operation";
import { filterListRows } from "../../components/ju";
import type { MysqlProfile } from "../../sdk/mysql";
import { backupInventory, backupSnapshot, type BackupCatalog, type BackupDatabase } from "./backups";
import { capture, listObjects, listSchemas } from "./capture";
import { matchDatabase, matchObjects, type MatchSource } from "./matching";
import { objectKey, type Identity } from "./model";
import type { Work } from "./work";

export interface Sources { catalog?: BackupCatalog; catalogError: string; profiles: MysqlProfile[] }
export type Side = "A" | "B";
export type Level = "kind" | "env" | "version" | "profile" | "database";
export interface Step {
    level: Level;
    label: string;
    value?: string;
    options: { value: string; label: string }[];
}
type Path = { kind?: undefined } | { kind: "backup"; env?: string; version?: string; database?: BackupDatabase }
    | { kind: "live"; profile?: string; schemas?: string[] };
type Source = { path: Path; schema?: string; objects: Identity[]; selected: string[]; search: string };
const empty = (path: Path): Source => ({ path, objects: [], selected: [], search: "" });
const option = (value: string) => ({ label: value, value });

function folders(path: Extract<Path, { kind: "backup" }>, catalog?: BackupCatalog) {
    const versions = catalog?.environments.find(item => item.name === path.env)?.versions ?? [];
    return { versions, databases: versions.find(item => item.name === path.version)?.databases ?? [] };
}

function steps(path: Path, schema: string | undefined, catalog: BackupCatalog | undefined, profiles: MysqlProfile[]) {
    const result: Step[] = [{ level: "kind", label: "来源", value: path.kind, options: [
        { value: "backup", label: "结构备份" }, { value: "live", label: "实时查询" },
    ] }];
    if (path.kind === "backup") {
        const { versions, databases } = folders(path, catalog);
        result.push({ level: "env", label: "备份环境", value: path.env, options: catalog?.environments.map(e => option(e.name)) ?? [] });
        if (path.env) result.push({ level: "version", label: "版本", value: path.version, options: versions.map(v => option(v.name)) });
        if (path.version) result.push({ level: "database", label: "数据库", value: path.database?.name,
            options: databases.map(db => ({ value: db.name, label: `${db.name}（${db.schema}）` })) });
    } else if (path.kind === "live") {
        result.push({ level: "profile", label: "连接", value: path.profile,
            options: profiles.map(p => ({ value: p.config.id, label: p.name })) });
        if (path.profile) result.push({ level: "database", label: "数据库", value: schema, options: path.schemas?.map(option) ?? [] });
    }
    return result;
}

async function resolve(source: Source, level: Level, value: string, context: Sources, other: MatchSource, signal: AbortSignal): Promise<Source> {
    const { path } = source;
    if (level === "kind") return empty(value === "live" ? { kind: "live" } : { kind: "backup" });
    if (path.kind === "backup") {
        if (level === "env") return empty({ kind: "backup", env: value });
        const next = { kind: "backup" as const, env: path.env, version: level === "version" ? value : path.version };
        const { databases } = folders(next, context.catalog);
        const database = level === "version" ? matchDatabase(databases, other.schema) : databases.find(db => db.name === value);
        if (!database) return empty(next);
        const objects = await backupInventory(database, signal);
        return { ...empty({ ...next, database }), schema: database.schema, objects, selected: matchObjects(objects, other.objects) };
    }
    if (path.kind !== "live") throw new Error("请选择来源。");
    const profile = context.profiles.find(p => p.config.id === (level === "profile" ? value : path.profile));
    if (!profile) throw new Error("连接已不存在。");
    const schemas = level === "profile" ? await listSchemas(profile, signal) : path.schemas ?? [];
    signal.throwIfAborted();
    const next = empty({ kind: "live", profile: profile.config.id, schemas });
    const schema = level === "profile" ? other.schema : value;
    if (!schema || !schemas.includes(schema)) return next;
    // Only the connection's schema names survive a database switch.
    const objects = await listObjects(profile, schema, signal);
    return { ...next, schema, objects, selected: matchObjects(objects, other.objects) };
}

export function useCompareSource(side: Side, context: Sources, invalidate: () => void) {
    const [source, setSource] = useState<Source>(() => empty({}));
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const active = useRef<AbortController | null>(null);
    useOperation({ active: pending, kind: "task", cancel: () => active.current?.abort() });
    useEffect(() => {
        const unregister = toolCloseCoordinator.register(`mysql-source-${side}`, () => {
            active.current?.abort();
            return true;
        });
        return () => { active.current?.abort(); unregister(); };
    }, [side]);

    const { path, schema, objects, selected } = source;
    const visible = useMemo(() => filterListRows(objects, source.search, ["name", "comment"]), [objects, source.search]);
    const { catalog, profiles } = context;
    const trail = useMemo(() => steps(path, schema, catalog, profiles), [path, schema, catalog, profiles]);
    const match = useMemo(() => {
        const keys = new Set(selected);
        return { schema, objects: objects.filter(item => keys.has(objectKey(item))) };
    }, [schema, objects, selected]);
    const replace = (next: Source) => {
        setError("");
        invalidate();
        setSource(next);
    };
    async function choose(step: Step, value: string, other: MatchSource) {
        active.current?.abort();
        setError("");
        if (step.value === value) { setPending(false); return; }
        const controller = new AbortController();
        active.current = controller;
        setPending(true);
        try {
            const next = await resolve(source, step.level, value, context, other, controller.signal);
            controller.signal.throwIfAborted();
            replace(next);
            return steps(next.path, next.schema, catalog, profiles).find(item => !item.value)?.level;
        } catch (cause) {
            const label = step.options.find(item => item.value === value)?.label ?? value;
            if (!controller.signal.aborted) setError(`读取${step.label}「${label}」失败：${cause instanceof Error ? cause.message : String(cause)}`);
        } finally {
            if (active.current === controller) {
                active.current = null;
                setPending(false);
            }
        }
    }
    async function obtain(work: Work) {
        if (path.kind === "backup" && path.database) return backupSnapshot(path.database, selected, work.signal);
        const profile = path.kind === "live" && context.profiles.find(p => p.config.id === path.profile);
        if (!profile || !schema) throw new Error(`${side} 的连接或数据库不可用。`);
        return capture(profile, schema, selected, work.signal,
            (done, total) => work.progress(`读取 ${side}：${done} / ${total}`));
    }
    return { side, source, pending, trail, match, visible, choose, replace, obtain,
        error: error || (path.kind === "backup" ? context.catalogError : ""),
        select: (selected: string[]) => {
            const keys = new Set(selected);
            if (selected.length !== source.selected.length || source.selected.some(key => !keys.has(key))) replace({ ...source, selected });
        },
        search: (search: string) => setSource({ ...source, search }),
    };
}

export type CompareSource = ReturnType<typeof useCompareSource>;
