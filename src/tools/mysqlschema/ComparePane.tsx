import { useState } from "react";
import {
    filterListRows, JuBadge, JuButton, JuCheckbox, JuConfirmDialog, JuEmptyState, JuInput,
    JuList, JuOverflowText, JuScrollArea, JuSelect, JuTabs, JuToast, JuToolbar,
} from "../../components/ju";
import type { MysqlProfile } from "../../sdk/mysql";
import { toolClient } from "../../sdk/ui";
import { useClipboardCopy } from "./useClipboardCopy";
import { backupSnapshot, type BackupCatalog } from "./backups";
import { capture, emptyLive, type LiveChoice, type Selection } from "./capture";
import { renderPlan, type CompareOptions, type Comparison, type DifferenceStatus } from "./compare";
import type { Snapshot } from "./model";
import { LivePicker, ObjectsPicker } from "./SourcePicker";
import { SchemaNotice } from "./SchemaNotice";
import type { SchemaWork, Work } from "./work";

const files = toolClient("mysqlschema");
type Source = {
    kind: "backup"; env: string; version: string; database: string; selected: Selection;
} | { kind: "live"; choice: LiveChoice };

const backup = (): Source => ({ kind: "backup", env: "", version: "", database: "", selected: [] });
const live = (): Source => ({ kind: "live", choice: emptyLive() });
const statuses: Record<DifferenceStatus, string> = {
    same: "相同", changed: "有变更", onlyA: "删除（仅 A）", onlyB: "新增（仅 B）",
};
const risks = { ready: "可导出", review: "需确认", blocked: "阻断" } as const;

function tree(catalog: BackupCatalog | undefined, source: Extract<Source, { kind: "backup" }>) {
    const env = catalog?.environments.find(node => node.name === source.env);
    const version = env?.versions.find(node => node.name === source.version);
    return { env, version, database: version?.databases.find(node => node.name === source.database) };
}

function SourceCard({ label, value, setValue, catalog, catalogError, profiles, work }: {
    label: string; value: Source; setValue: (source: Source) => void; catalog?: BackupCatalog; catalogError: string;
    profiles: MysqlProfile[]; work: SchemaWork;
}) {
    const current = value.kind === "backup" ? tree(catalog, value) : undefined;
    return <section className="mysql-source" aria-label={label}>
        <h2>{label}</h2>
        <JuSelect label="来源" value={value.kind} disabled={work.busy} options={[
            { value: "backup", label: "结构备份" }, { value: "live", label: "实时查询" },
        ]} onValueChange={kind => setValue(kind === "live" ? live() : backup())} />
        {value.kind === "live" ? <LivePicker profiles={profiles} work={work} choice={value.choice}
            onChange={choice => setValue({ kind: "live", choice })} /> : <>
            {!catalog && <SchemaNotice text={catalogError || "备份目录尚不可用。"} level={catalogError ? "error" : "info"} />}
            <div className="mysql-fields">
                <JuSelect label="备份环境" value={value.env} disabled={work.busy || !catalog}
                    options={(catalog?.environments ?? []).map(node => ({ value: node.name, label: node.name }))}
                    onValueChange={env => setValue({ ...value, env, version: "", database: "", selected: [] })} />
                <JuSelect label="版本" value={value.version} disabled={work.busy || !current?.env}
                    options={(current?.env?.versions ?? []).map(node => ({ value: node.name, label: node.name }))}
                    onValueChange={version => setValue({ ...value, version, database: "", selected: [] })} />
                <JuSelect label="库别名" value={value.database} disabled={work.busy || !current?.version}
                    options={(current?.version?.databases ?? []).map(node => ({ value: node.name, label: `${node.name}（${node.schema}）` }))}
                    onValueChange={database => setValue({ ...value, database, selected: [] })} />
            </div>
            {current?.database && <>
                <JuBadge>{current.database.complete ? "完整可见范围" : "部分备份"}</JuBadge>
                <ObjectsPicker key={current.database.path.join("/")} objects={current.database.objects} selected={value.selected} disabled={work.busy}
                    onChange={selected => setValue({ ...value, selected })} />
            </>}
        </>}
    </section>;
}

function isReady(source: Source, catalog: BackupCatalog | undefined, profiles: MysqlProfile[]) {
    if (source.kind === "backup") return Boolean(tree(catalog, source).database);
    return Boolean(source.choice.schema && source.choice.objects !== null && profiles.some(item => item.config.id === source.choice.profile));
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

export function ComparePane({ catalog, catalogError, profiles, work }: {
    catalog?: BackupCatalog; catalogError: string; profiles: MysqlProfile[]; work: SchemaWork;
}) {
    const [a, setA] = useState<Source>(backup);
    const [b, setB] = useState<Source>(live);
    const [schema, setSchema] = useState("");
    const [output, setOutput] = useState<{ comparison: Comparison; a: Snapshot; b: Snapshot }>();
    const [generated, setGenerated] = useState<{ comparison: Comparison; schema: string }>();
    const [resultTab, setResultTab] = useState("diff");
    const [selected, setSelected] = useState<string>();
    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState("different");
    const [kindFilter, setKindFilter] = useState("all");
    const [riskIds, setRiskIds] = useState<string[]>([]);
    const [confirmed, setConfirmed] = useState<string[]>([]);
    const invalidatePlan = () => { setGenerated(undefined); setConfirmed([]); setRiskIds([]); setResultTab("diff"); };
    const invalidate = () => { setOutput(undefined); invalidatePlan(); };
    const setSource = (set: typeof setA) => (source: Source) => { set(source); invalidate(); };
    const run = () => {
        invalidate();
        void work.run("采集结构", async task => {
            const first = await obtain("A", a, catalog, profiles, task);
            const second = await obtain("B", b, catalog, profiles, task);
            task.progress("比较结构");
            const comparison = await calculate(first, second, { schema: first.schema, generate: false }, task.signal);
            setOutput({ comparison, a: first, b: second });
            setSelected(comparison.differences.find(row => row.status !== "same")?.id ?? "database");
        });
    };
    const generate = () => {
        if (!output) return;
        invalidatePlan();
        void work.run("生成 A → B DDL", async ({ signal }) => {
            const destination = schema.trim() || output.a.schema;
            if ([...destination].length > 64 || destination.includes("\0")) throw new Error("执行库名称无效。");
            const comparison = await calculate(output.a, output.b, { schema: destination }, signal);
            setGenerated({ comparison, schema: destination });
            setResultTab("ddl");
        });
    };
    const plan = output && generated && renderPlan(generated.comparison, new Set(confirmed), generated.schema,
        `A：${output.a.source} (${output.a.completedAt}, ${output.a.server.version})\nB：${output.b.source} (${output.b.completedAt}, ${output.b.server.version})`);
    const steps = generated?.comparison.steps ?? [];
    const rows = output?.comparison.differences ?? [];
    const visibleRows = filterListRows(rows, search, ["label"]).filter(row =>
        (filter === "all" || (filter === "different" ? row.status !== "same" : filter === row.status))
        && (kindFilter === "all" || kindFilter === (row.kind ?? "database")));
    const { copyText, copyError } = useClipboardCopy();
    const beginExport = () => {
        if (!plan || !steps.length) return;
        void work.run("导出 SQL", async () => {
            await files.exportText("mysql-schema-a-to-b.sql", "sql", plan.text);
        });
    };
    return <div className="mysql-compare">
        {copyError && <JuToast>{copyError}</JuToast>}
        <div className="mysql-sources">
            <SourceCard label="A · 当前结构" profiles={profiles} catalog={catalog} catalogError={catalogError} work={work} value={a} setValue={setSource(setA)} />
            <SourceCard label="B · 目标结构" profiles={profiles} catalog={catalog} catalogError={catalogError} work={work} value={b} setValue={setSource(setB)} />
        </div>
        <JuToolbar>
            <JuButton variant="outline" disabled={work.busy} onClick={() => { setA(b); setB(a); setSchema(""); invalidate(); }}>交换 A / B</JuButton>
            <JuButton disabled={work.busy || !isReady(a, catalog, profiles) || !isReady(b, catalog, profiles)} onClick={run}>开始对比</JuButton>
            <SchemaNotice text="仅比较勾选的对象；仅 A 有的对象视为删除，均未勾选时只比较库属性。" />
        </JuToolbar>
        {output && <JuToolbar>
            <JuInput label="执行库" value={schema} placeholder={output.a.schema} disabled={work.busy}
                onChange={event => { setSchema(event.target.value); invalidatePlan(); }} />
            <JuButton disabled={work.busy} onClick={generate}>生成 A → B DDL</JuButton>
        </JuToolbar>}
        {output && <JuTabs label="结构对比结果" value={resultTab} onValueChange={setResultTab} tabs={[
            { id: "diff", label: `差异 (${rows.filter(row => row.status !== "same").length})`, content: <>
                <JuToolbar>
                    <JuInput label="搜索差异" type="search" placeholder="搜索差异" value={search}
                        onChange={event => setSearch(event.currentTarget.value)} />
                    <JuSelect label="状态" value={filter} options={[
                        { value: "different", label: "仅差异" }, { value: "all", label: "全部" },
                        ...Object.entries(statuses).map(([value, label]) => ({ value, label })),
                    ]} onValueChange={setFilter} />
                    <JuSelect label="对象类型" value={kindFilter} options={[
                        { value: "all", label: "全部" }, { value: "database", label: "库" },
                        { value: "table", label: "表" }, { value: "view", label: "视图" },
                    ]} onValueChange={setKindFilter} />
                </JuToolbar>
                <div className="mysql-difference-layout"><JuList label="差异列表" maxHeight="50vh" columns={[
                    { key: "object", title: "对象", minWidth: 110, render: row =>
                        <JuButton variant="ghost" size="compact" title={row.label} onClick={() => setSelected(row.id)}>
                            <span className="mysql-difference-name">{row.label}</span>
                        </JuButton> },
                    { key: "status", title: "状态", width: 112, render: row => <JuBadge>{statuses[row.status]}</JuBadge> },
                    { key: "notes", title: "差异", minWidth: 100, render: row => <JuOverflowText text={row.notes.join("；") || "—"} /> },
                ]} rows={visibleRows} rowKey="id" selectedKey={selected} onRowClick={row => setSelected(row.id)}
                    emptyMessage="当前范围无匹配差异" />
                {rows.filter(row => row.id === selected).map(row => <section key={row.id} className="mysql-difference-detail">
                    {Boolean(row.properties?.length) && <JuList label="变更属性" maxHeight="36vh" columns={[
                        { key: "name", title: "变更项", minWidth: 100 },
                        { key: "before", title: "A", render: value => <code><JuOverflowText text={value.before ?? "—"} /></code> },
                        { key: "after", title: "B", render: value => <code><JuOverflowText text={value.after ?? "—"} /></code> },
                    ]} rows={row.properties ?? []} rowKey={value => JSON.stringify(value)} />}
                    <div className="mysql-sources">
                        <div><h3>A：{row.label}</h3><JuScrollArea className="mysql-sql"><pre>{row.before ?? "未提供定义"}</pre></JuScrollArea></div>
                        <div><h3>B：{row.label}</h3><JuScrollArea className="mysql-sql"><pre>{row.after ?? "未提供定义"}</pre></JuScrollArea></div>
                    </div>
                </section>)}</div>
            </> },
            ...(generated && plan ? [{ id: "ddl", label: "A → B DDL", content: <>
                <p>执行库：{generated.schema} · {plan.executable} 个可执行步骤 · {plan.omitted} 个未纳入步骤</p>
                <JuScrollArea className="mysql-plan-list">{steps.map(step => <div key={step.id}>
                    <JuBadge variant={step.risk === "review" ? "warning" : step.risk === "blocked" ? "destructive" : "success"}>{risks[step.risk]}</JuBadge>
                    {step.risk === "review" ? <JuCheckbox label={step.label} checked={riskIds.includes(step.id)} onCheckedChange={value => {
                        setRiskIds(ids => value ? [...ids, step.id] : ids.filter(id => id !== step.id));
                        setConfirmed([]);
                    }} /> : <span>{step.label}</span>}
                    {step.reason && <SchemaNotice text={step.reason} level={step.risk === "blocked" ? "error" : "warning"} />}
                </div>)}</JuScrollArea>
                <JuToolbar>
                    <JuConfirmDialog title="确认加入风险 SQL" description={`执行库：${generated.schema}。确认纳入：${steps.filter(step => riskIds.includes(step.id)).map(step => step.label).join("、")}。`}
                        trigger={<JuButton variant="outline" disabled={work.busy || !riskIds.length}>确认所选风险项</JuButton>}
                        onConfirm={() => setConfirmed([...riskIds])} />
                    <JuButton variant="outline" disabled={!steps.length || work.busy} onClick={() => void copyText(plan.text)}>复制 SQL</JuButton>
                    <JuButton disabled={!steps.length || work.busy} onClick={beginExport}>导出 SQL</JuButton>
                </JuToolbar>
                {steps.length || plan.omitted ? <JuScrollArea className="mysql-sql"><pre>{plan.text}</pre></JuScrollArea> : <JuEmptyState title="没有需要导出的 SQL" />}
            </> }] : []),
        ]} />}
    </div>;
}
