import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Play, RefreshCw, Square } from "lucide-react";
import { JuAccordion, JuBadge, JuButton, JuEmptyState, JuIconButton, JuSelect } from "../../components/ju";
import type { MysqlProfile } from "../../sdk/mysql";
import { backupSnapshot, type BackupCatalog } from "./backups";
import { capture, emptyLive, type LiveChoice, type Selection } from "./capture";
import { statuses, type CompareOptions, type Comparison } from "./compare";
import { CompareResults } from "./CompareResults";
import { PlanDialog } from "./PlanDialog";
import { objectKey, type Snapshot } from "./model";
import { LivePicker, ObjectsPicker } from "./SourcePicker";
import { SchemaNotice } from "./SchemaNotice";
import type { SchemaWork, Work } from "./work";
import "./compare.css";

type Source = {
    kind: "backup"; env: string; version: string; database: string; selected: Selection;
} | { kind: "live"; choice: LiveChoice };
interface Context {
    catalog?: BackupCatalog; catalogError: string; profiles: MysqlProfile[]; work: SchemaWork;
}
export interface Result { comparison: Comparison; a: Snapshot; b: Snapshot }
const backup = (): Source => ({ kind: "backup", env: "", version: "", database: "", selected: [] });
const live = (): Source => ({ kind: "live", choice: emptyLive() });

function tree(catalog: BackupCatalog | undefined, source: Extract<Source, { kind: "backup" }>) {
    const env = catalog?.environments.find(node => node.name === source.env);
    const version = env?.versions.find(node => node.name === source.version);
    return { env, version, database: version?.databases.find(node => node.name === source.database) };
}

function sourceInfo(source: Source, { catalog, profiles }: Context) {
    const data = source.kind === "backup" ? tree(catalog, source).database : source.choice;
    const profile = source.kind === "live" && profiles.find(p => p.config.id === source.choice.profile);
    const path = source.kind === "backup" ? [source.env, source.version] : [profile && profile.name];
    const name = source.kind === "backup" ? source.database : source.choice.schema;
    const selected = source.kind === "backup" ? source.selected : source.choice.selected;
    const keys = selected === "all" ? null : new Set(selected);
    const objects = data?.objects?.filter(item => !keys || keys.has(objectKey(item))) ?? [];
    const tables = objects.filter(item => item.kind === "table").length;
    return { path: path.filter(Boolean).join(" / "), name, tables, views: objects.length - tables,
        count: objects.length, ready: Boolean(data?.objects && name && (source.kind === "backup" || profile)) };
}

function Summary({ side, info, source }: { side: "A" | "B"; info: ReturnType<typeof sourceInfo>; source: Source }) {
    const prompt = side === "A" ? "选择当前结构" : "选择目标结构";
    return <span className="mysql-summary">
        <strong>{side}</strong>
        <span className="mysql-summary-text">
            <span><JuBadge>{source.kind === "backup" ? "备份" : "实时"}</JuBadge>
                {info.path && <span title={info.path}>{info.path} / </span>}
                <b title={info.name}>{info.name || prompt}</b>
            </span>
            <small>{info.ready ? `${info.tables} 张表 · ${info.views} 张视图` : "选择备份或实时数据库"}</small>
        </span>
    </span>;
}

function SourceCard({ label, value, setValue, catalog, catalogError, profiles, work }: Context & {
    label: string; value: Source; setValue: (source: Source) => void;
}) {
    const current = value.kind === "backup" ? tree(catalog, value) : undefined;
    const database = current?.database;
    return <section className="mysql-source" aria-label={label}>
        <JuSelect label="来源" value={value.kind} disabled={work.busy} options={[
            { value: "backup", label: "结构备份" }, { value: "live", label: "实时查询" },
        ]} onValueChange={kind => setValue(kind === "live" ? live() : backup())} />
        {value.kind === "live" ? <LivePicker profiles={profiles} work={work} choice={value.choice}
            onChange={choice => setValue({ kind: "live", choice })} /> : <>
            <div className="mysql-fields">
                <JuSelect label="备份环境" value={value.env} disabled={work.busy || !catalog}
                    options={(catalog?.environments ?? []).map(node => ({ value: node.name, label: node.name }))}
                    onValueChange={env => setValue({ ...value, env, version: "", database: "", selected: [] })} />
                <JuSelect label="版本" value={value.version} disabled={work.busy || !current?.env}
                    options={(current?.env?.versions ?? []).map(node => ({ value: node.name, label: node.name }))}
                    onValueChange={version => setValue({ ...value, version, database: "", selected: [] })} />
                <JuSelect label="库别名" value={value.database} disabled={work.busy || !current?.version}
                    options={(current?.version?.databases ?? []).map(node => ({ value: node.name, label: node.name }))}
                    onValueChange={database => setValue({ ...value, database, selected: [] })} />
            </div>
            <ObjectsPicker key={database?.path.join("/")} objects={database?.objects ?? []} selected={value.selected}
                disabled={work.busy || !database} placeholder={database ? undefined : "请选择备份库"}
                accessory={database ? <JuBadge>{database.complete ? "完整可见范围" : "部分备份"}</JuBadge>
                    : !catalog && <SchemaNotice text={catalogError || "备份目录尚不可用。"} level={catalogError ? "error" : "info"} />}
                onChange={selected => setValue({ ...value, selected })} />
        </>}
    </section>;
}

async function obtain(label: string, source: Source, catalog: BackupCatalog | undefined, profiles: MysqlProfile[], work: Work) {
    if (source.kind === "backup") {
        const { database } = tree(catalog, source);
        if (!database) throw new Error(`${label} 的备份库已不存在。`);
        const snapshot = await backupSnapshot(database, source.selected, work.signal);
        return { ...snapshot, source: database.path.join(" / ") };
    }
    const profile = profiles.find(profile => profile.config.id === source.choice.profile);
    if (!profile) throw new Error(`${label} 的连接已不存在。`);
    return capture(profile, source.choice.schema, source.choice.selected, work.signal,
        (done, total) => work.progress(`读取 ${label}：${done} / ${total}`));
}

function calculate(a: Snapshot, b: Snapshot, options: CompareOptions, signal: AbortSignal): Promise<Comparison> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL("./compare.worker.ts", import.meta.url), { type: "module" });
        function finish() {
            worker.terminate();
            signal.removeEventListener("abort", cancel);
        }
        function cancel() {
            finish();
            reject(signal.reason);
        }
        signal.addEventListener("abort", cancel, { once: true });
        worker.onmessage = ({ data }: MessageEvent<{ result?: Comparison; error?: string }>) => {
            finish();
            if (data.result) resolve(data.result);
            else reject(new Error(data.error ?? "无法生成对比结果。"));
        };
        worker.onerror = () => { finish(); reject(new Error("对比任务异常终止。")); };
        try { worker.postMessage([a, b, options]); } catch (error) { finish(); reject(error); }
    });
}

export function ComparePane(context: Context) {
    const { catalog, profiles, work } = context;
    const [a, setA] = useState<Source>(backup);
    const [b, setB] = useState<Source>(live);
    const [open, setOpen] = useState(false);
    const [output, setOutput] = useState<Result>();
    const [generated, setGenerated] = useState<Comparison>();
    const [filter, setFilter] = useState("different");
    const settings = useRef<HTMLDivElement>(null);
    // React capture follows portal children too. Defer outside clicks until the clicked control has run.
    const inside = useRef(new WeakSet<Event>());
    useEffect(() => {
        if (!open) return;
        const outside = (event: Event) => {
            if (!inside.current.has(event)) setOpen(false);
        };
        const focus = (event: FocusEvent) => {
            if (event.target instanceof Element && event.target.matches(":focus-visible")) outside(event);
        };
        document.addEventListener("click", outside);
        document.addEventListener("focusin", focus);
        return () => {
            document.removeEventListener("click", outside);
            document.removeEventListener("focusin", focus);
        };
    }, [open]);
    const first = sourceInfo(a, context);
    const second = sourceInfo(b, context);
    const ready = first.ready && second.ready;
    const hint = !ready ? "请选择 A 和 B 的对比范围" : !first.count && !second.count ? "仅对比数据库默认属性"
        : !second.count ? "B 未选择对象，A 中所选对象将视为删除" : !first.count ? "A 未选择对象，B 中所选对象将视为新增"
        : "仅对比勾选的表和视图";
    const change = (setter: typeof setA) => (source: Source) => {
        setOutput(undefined);
        setGenerated(undefined);
        setter(source);
    };
    const run = () => {
        setOpen(false);
        setOutput(undefined);
        setFilter("different");
        void work.run("采集结构", async task => {
            const left = await obtain("A", a, catalog, profiles, task);
            const right = await obtain("B", b, catalog, profiles, task);
            task.progress("比较结构");
            const comparison = await calculate(left, right, { schema: left.schema, generate: false }, task.signal);
            setOutput({ comparison, a: left, b: right });
        });
    };
    const rows = output?.comparison.differences ?? [];
    const generate = () => {
        if (!output) return;
        void work.run("生成 A → B DDL", async ({ signal }) => {
            setGenerated(await calculate(output.a, output.b, { schema: output.a.schema }, signal));
        });
    };
    return <div className="mysql-compare">
        <div className="mysql-settings" ref={settings}
            onClickCapture={event => inside.current.add(event.nativeEvent)}
            onFocusCapture={event => inside.current.add(event.nativeEvent)}
            onKeyDown={event => {
                if (event.key !== "Escape" || event.defaultPrevented || !open || !event.currentTarget.contains(event.target as Node)) return;
                setOpen(false);
                settings.current?.querySelector<HTMLButtonElement>(".ju-accordion-trigger")?.focus();
            }}>
            <JuAccordion open={open} onOpenChange={setOpen} heading={<>
                <Summary side="A" info={first} source={a} /><Summary side="B" info={second} source={b} />
            </>} action={<JuIconButton label="交换 A / B" title="交换 A / B" disabled={work.busy}
                onClick={() => { change(setA)(b); setB(a); }}><ArrowLeftRight size={17} /></JuIconButton>}>
                <div className="mysql-sources">
                    <SourceCard {...context} label="A · 当前结构" value={a} setValue={change(setA)} />
                    <SourceCard {...context} label="B · 目标结构" value={b} setValue={change(setB)} />
                </div>
            </JuAccordion>
        </div>
        <div className="mysql-compare-bar">
            {work.busy ? <><JuButton variant="outline" onClick={work.cancel}><Square size={13} />取消任务</JuButton>
                <span role="status">{work.status}</span></> : <>
                <JuButton variant={output ? "outline" : "primary"} disabled={!ready} onClick={run}>
                    {output ? <><RefreshCw size={14} />重新对比</> : <><Play size={14} />开始对比</>}
                </JuButton>
                {work.error && <SchemaNotice text={work.error} level="error" />}
                {!output ? <span data-warning={ready && !second.count && first.count > 0}>{hint}</span> : <>
                    {Object.entries(statuses).map(([value, label]) =>
                        <JuButton key={value} variant="ghost" size="compact" data-status={value} aria-pressed={filter === value}
                            onClick={() => setFilter(filter === value ? "different" : value)}>
                            {label} {rows.filter(row => row.status === value).length}
                        </JuButton>)}
                    <JuButton disabled={!rows.some(row => row.status !== "same")} onClick={generate}>生成 A → B DDL</JuButton>
                </>}
            </>}
        </div>
        {output ? <CompareResults result={output} filter={filter} setFilter={setFilter} /> :
            <JuEmptyState title={work.busy ? work.status : work.error ? "操作失败" : ready ? "已选择对比范围" : "尚未选择对比范围"}
                description={work.error || (ready ? "开始对比后，在这里查看结构差异。" : "展开上方来源设置，选择当前结构和目标结构。")}
                action={!open && !ready && !work.busy && <JuButton variant="outline" onClick={event => {
                    inside.current.add(event.nativeEvent);
                    setOpen(true);
                    settings.current?.querySelector<HTMLButtonElement>(".ju-accordion-trigger")?.focus();
                }}>设置对比来源</JuButton>} />}
        {output && generated && <PlanDialog output={output} initial={generated} work={work} onClose={() => setGenerated(undefined)}
            calculate={(schema, signal) => calculate(output.a, output.b, { schema }, signal)} />}
    </div>;
}
