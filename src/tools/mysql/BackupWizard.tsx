import mysql from "./mysql.module.css";
import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
    filterListRows, JuButton, JuDialog, JuIconButton, JuInput, JuList, JuOverflowText, JuPagination, JuSelect,
} from "../../components/ju";
import type { MysqlProfile } from "./profiles";
import { useOperation } from "../../sdk/operation";
import { checkedName, saveBackup, type BackupDatabase, type BackupVersion } from "./backups";
import { capture, listObjects, listSchemas } from "./capture";
import { labelKind, objectKey, type Identity } from "./model";
import { MysqlNotice } from "./MysqlNotice";
import type { MysqlWork } from "./work";

const pageSize = 60;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
type Keys = Set<string | number>;

function ObjectSelection({ objects, keys, onChange, busy, empty }: {
    objects: Identity[]; keys: Keys; onChange: (keys: Keys) => void; busy: boolean; empty: string;
}) {
    const [search, setSearch] = useState("");
    const [kind, setKind] = useState("all");
    const [page, setPage] = useState(1);
    const tables = objects.filter(item => item.kind === "table");
    const selectedTables = tables.filter(item => keys.has(objectKey(item))).length;
    const filtered = filterListRows(kind === "all" ? objects : objects.filter(item => item.kind === kind),
        search, ["name", "comment"]);
    const pages = Math.ceil(filtered.length / pageSize);
    const groups = [["all", "全部", objects.length], ["table", "表", tables.length],
        ["view", "视图", objects.length - tables.length]] as const;
    return <div className={mysql.objectSelection}>
        <div className={mysql.selectionTools}>
            <div role="group" aria-label="对象类型">
                {groups.map(([id, label, count]) => <JuButton key={id} variant="ghost" aria-pressed={kind === id}
                    onClick={() => { setKind(id); setPage(1); }}>{label} {count}</JuButton>)}
            </div>
            <JuInput label="搜索对象名称或注释" labelHidden type="search" placeholder="搜索对象名称或注释"
                value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
        </div>
        <JuList key={page} label="备份对象" rowKey={objectKey} rowHeight={36}
            rows={filtered.slice((page - 1) * pageSize, page * pageSize)}
            selection={{ keys, filteredRows: filtered, onChange, disabled: busy, label: row => `选择 ${row.name}` }}
            emptyMessage={objects.length ? "没有匹配的对象" : empty}
            columns={[
                { key: "name", title: "对象名称", minWidth: 200, render: row => <JuOverflowText text={row.name} /> },
                { key: "kind", title: "类型", width: 86, render: row => labelKind(row.kind) },
                { key: "comment", title: "注释", minWidth: 160, render: row => <JuOverflowText text={row.comment || "—"} /> },
            ]} />
        <div className={mysql.selectionCount}>
            <span aria-live="polite">已选择 {keys.size} / {objects.length} 个对象（表 {selectedTables}，视图 {keys.size - selectedTables}）</span>
            {pages > 1 && <JuPagination page={page} pageCount={pages} onPageChange={setPage} />}
        </div>
    </div>;
}

export function BackupWizard({ version, previous, profiles, work, refresh, onClose }: {
    version: BackupVersion; previous?: BackupDatabase; profiles: MysqlProfile[]; work: MysqlWork;
    refresh: () => Promise<void>; onClose: (path?: string[]) => void;
}) {
    const [source, setSource] = useState(() => {
        const matches = profiles.filter(p => previous?.sourceId ? p.config.id === previous.sourceId : p.name === previous?.source);
        return { profile: matches.length === 1 ? matches[0] : undefined, preferred: previous?.schema };
    });
    const { profile } = source;
    const [schemas, setSchemas] = useState<string[]>();
    const [schema, setSchema] = useState("");
    const [customAlias, setCustomAlias] = useState(previous?.name);
    const alias = customAlias ?? schema;
    const [error, setError] = useState("");
    const [selecting, setSelecting] = useState(false);
    const [objects, setObjects] = useState<Identity[]>();
    const [keys, setKeys] = useState<Keys>();
    const request = useRef<AbortController | null>(null);
    const schemaRequest = useRef<AbortController | null>(null);
    const loading = Boolean(profile && !schemas);

    useEffect(() => {
        if (!source.profile) return;
        const controller = new AbortController();
        schemaRequest.current = controller;
        const { signal } = controller;
        void listSchemas(source.profile, signal).then(names => {
            if (signal.aborted) return;
            setSchemas(names);
            const chosen = source.preferred && names.includes(source.preferred) ? source.preferred : "";
            setSchema(chosen);
        }).catch(error => {
            if (signal.aborted) return;
            setSchemas([]);
            setSchema("");
            setError(message(error));
        });
        return () => controller.abort();
    }, [source]);
    useEffect(() => () => request.current?.abort(), []);

    function load(profile: MysqlProfile, preferred?: string) {
        setError("");
        setSource({ profile, preferred });
        setSchemas(undefined);
        if (!preferred) {
            setSchema("");
            setKeys(undefined);
        }
    }

    async function next() {
        if (!profile || !schema || loading) return;
        const controller = new AbortController();
        request.current = controller;
        const { signal } = controller;
        try {
            checkedName(alias, version.databases, previous);
            setError("");
            setSelecting(true);
            const rows = await listObjects(profile, schema, signal);
            if (signal.aborted) return;
            const prior = keys ?? (previous && !previous.complete ? new Set(previous.objects.map(objectKey)) : undefined);
            setKeys(new Set(rows.map(objectKey).filter(key => !prior || prior.has(key))));
            setObjects(rows);
        } catch (error) {
            if (!signal.aborted) setError(message(error));
        }
    }

    function back() {
        request.current?.abort();
        work.setError("");
        setError("");
        setObjects(undefined);
        setSelecting(false);
    }

    function confirm() {
        if (!profile || !objects || !keys?.size) return;
        void work.run("采集数据库结构", async task => {
            const snapshot = await capture(profile, schema, [...keys].map(String), task.signal,
                (done, total) => task.progress(`采集与复核 ${done} / ${total}`), true);
            task.signal.throwIfAborted();
            const path = [...version.path, alias];
            task.committing();
            task.progress("保存备份…");
            await saveBackup(path, snapshot, previous?.note ?? "", previous?.revision ?? null, task.signal);
            await refresh();
            onClose(path);
        });
    }

    function cancel() {
        if (work.busy) return work.cancel();
        work.setError("");
        onClose();
    }
    useOperation({ active: selecting && !work.busy, cancel: back });
    useOperation({ active: loading, kind: "task", cancel: () => {
        schemaRequest.current?.abort();
        setSchemas([]);
        setSchema("");
    } });
    const path = (selecting ? [...version.path, alias] : version.path).join(" / ");
    return <JuDialog open title={previous ? "重新备份" : "新建备份"}
        className={selecting ? mysql.wizardObjects : mysql.wizardSource}
        titleAccessory={<>
            {(error || work.error) && <MysqlNotice text={error || work.error} level="error" />}
            <span className={mysql.step}>{selecting ? 2 : 1} / 2</span>
        </>}
        onOpenChange={open => { if (!open && !work.busy) cancel(); }}
        footer={<>
            {work.busy && <span className={mysql.backupProgress} role="status">{work.status}</span>}
            <JuButton variant="outline" disabled={work.committing} onClick={cancel}>取消</JuButton>
            {selecting ? <>
                <JuButton variant="outline" disabled={work.busy} onClick={back}>上一步</JuButton>
                <JuButton disabled={work.busy || !objects || !keys?.size} onClick={confirm}>确认</JuButton>
            </> : <JuButton disabled={loading || !schema || !alias} onClick={() => void next()}>下一步</JuButton>}
        </>}>
        <div className={mysql.wizardContext}>
            <div title={path}>{path}</div>
            {selecting && <div title={`${profile?.name} / ${schema}`}>{profile?.name} / {schema}</div>}
        </div>
        {selecting ? <ObjectSelection objects={objects ?? []} keys={objects && keys ? keys : new Set()} onChange={setKeys}
            busy={work.busy} empty={error ? "读取失败，请返回上一步重试" : objects ? "没有可见的表或视图" : "正在读取表与视图…"} />
            : <div className={mysql.form}>
                <div className={mysql.connectionChoice}>
                    <JuSelect label="连接" value={profile?.config.id ?? ""} placeholder={profiles.length ? "请选择连接" : "暂无可用连接"}
                        options={profiles.map(p => ({ value: p.config.id, label: p.name }))}
                        onValueChange={id => {
                            const current = profiles.find(p => p.config.id === id);
                            if (current && current !== profile) load(current);
                        }} />
                    <JuIconButton label="刷新数据库列表" title="刷新数据库列表" disabled={!profile || loading}
                        onClick={() => profile && load(profile, schema)}>
                        <RefreshCw size={16} className={loading ? mysql.refreshing : undefined} />
                    </JuIconButton>
                </div>
                <JuSelect label="数据库" value={schema} disabled={!schemas?.length}
                    placeholder={loading ? "正在读取数据库…" : schemas?.length === 0 ? "没有可见的数据库" : "请选择数据库"}
                    options={(schemas ?? []).map(value => ({ value, label: value }))}
                    onValueChange={value => {
                        if (value !== schema) setKeys(undefined);
                        setSchema(value);
                        setError("");
                    }} />
                <JuInput label="数据库别名" value={alias} readOnly={Boolean(previous)} maxLength={100}
                    onChange={event => { setCustomAlias(event.target.value); setError(""); }} />
            </div>}
    </JuDialog>;
}
