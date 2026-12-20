import compareStyles from "./compare.module.css";
import { useMemo, useRef, useState } from "react";
import { useOperation } from "../../sdk/operation";
import { record, step } from "../../sdk/diagnostics";
import { ArrowLeftRight, ChevronDown, Play, Square } from "lucide-react";
import { JuButton, JuEmptyState, JuIconButton, JuInput } from "../../components/ju";
import { statuses, type Comparison } from "./compare";
import { changeSet, selectedGroups, validateChanges } from "./changes";
import { generateDdl } from "./generate-ddl";
import { CompareResults } from "./CompareResults";
import { PlanDialog } from "./PlanDialog";
import type { Snapshot } from "./model";
import { ObjectsPicker } from "./SourcePicker";
import { SourceBreadcrumb, type MenuLevel } from "./SourceBreadcrumb";
import { useCompareSource, type CompareSource, type Side, type Sources } from "./useCompareSource";
import { MysqlNotice } from "./MysqlNotice";
import type { MysqlWork } from "./work";

export interface Result { comparison: Comparison; a: Snapshot; b: Snapshot }

function calculate(a: Snapshot, b: Snapshot, signal: AbortSignal): Promise<Comparison> {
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
        try { worker.postMessage([a, b]); } catch (error) { finish(); reject(error); }
    });
}

export function ComparePane(context: Sources & { work: MysqlWork }) {
    const { work } = context;
    const [open, setOpen] = useState(true);
    const [menu, setMenu] = useState<{ side: Side; level?: MenuLevel }>();
    const toggle = useRef<HTMLButtonElement>(null);
    const [output, setOutput] = useState<Result>();
    const [selected, setSelected] = useState<Set<string>>();
    const [destination, setDestination] = useState("");
    const [generated, setGenerated] = useState("");
    const changes = useMemo(() => output && changeSet(output), [output]);
    const available = useMemo(() => changes ? [...changes.values()].flatMap(group => group.items) : [], [changes]);
    const picked = useMemo(() => changes && selected ? selectedGroups(changes, selected) : [], [changes, selected]);
    const issues = useMemo(() => changes ? validateChanges(picked, changes) : new Map<string, string>(), [changes, picked]);
    const schema = destination.trim();
    const invalid = !schema || [...schema].length > 64 || schema.includes("\0");
    const [filter, setFilter] = useState("different");
    function invalidate() {
        setOutput(undefined);
        setSelected(undefined);
        setGenerated("");
        work.setError("");
    }
    const a = useCompareSource("A", context, invalidate);
    const b = useCompareSource("B", context, invalidate);
    const pending = a.pending || b.pending;
    const ready = !!a.source.schema && !!b.source.schema;
    const first = a.source.selected.length;
    const second = b.source.selected.length;
    const hint = !ready ? "请选择 A 和 B 的对比范围" : !first && !second ? "仅对比数据库默认属性"
        : !second ? "B 未选择对象，A 中所选对象将视为删除" : !first ? "A 未选择对象，B 中所选对象将视为新增"
        : "仅对比勾选的表和视图";
    function collapse() {
        setMenu(undefined);
        setOpen(false);
    }
    function breadcrumb(model: CompareSource, other: CompareSource) {
        const { side } = model;
        return <SourceBreadcrumb model={model} disabled={work.busy} menu={menu?.side === side ? menu.level : undefined}
            show={level => {
                if (level) { setOpen(true); setMenu({ side, level }); }
                else setMenu(current => current?.side === side ? undefined : current);
            }}
            choose={async (step, value) => {
                // A delayed response must not reopen a menu after the user moved on.
                const intent = { side };
                setMenu(intent);
                const level = await model.choose(step, value, other.match);
                setMenu(current => current !== intent ? current : level ? { side, level } : undefined);
            }} />;
    }
    const run = () => {
        collapse();
        setFilter("different");
        void work.run("采集结构", async task => {
            const left = await step(task.trace, "source.a", () => a.obtain(task), 2000);
            const right = await step(task.trace, "source.b", () => b.obtain(task), 2000);
            task.progress("比较结构");
            const started = performance.now();
            const comparison = await calculate(left, right, task.signal);
            record(task.trace, "differences", started, 1000, false, undefined, comparison.differences.length);
            setOutput({ comparison, a: left, b: right });
        });
    };
    const rows = output?.comparison.differences ?? [];
    const startSelection = () => {
        if (!output) return;
        collapse();
        work.setError("");
        setDestination(output.a.schema);
        setSelected(new Set(available.map(item => item.id)));
    };
    const generate = () => {
        if (!changes || !selected) return;
        try {
            work.setError("");
            collapse();
            setGenerated(generateDdl(changes, selected, schema));
        } catch (error) {
            work.setError(error instanceof Error ? error.message : String(error));
        }
    };
    const cancelSelection = () => {
        collapse();
        setSelected(undefined);
        setDestination("");
        work.setError("");
    };
    useOperation({ active: !!selected && !pending, cancel: cancelSelection });
    useOperation({ active: open && !pending, cancel: () => { collapse(); toggle.current?.focus(); } });
    return <div className={compareStyles.compare} data-expanded={open}>
        <div className={compareStyles.settings}>
            <div className={compareStyles.sourceHeading} onClick={event => {
                if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) || event.target.closest("button")) return;
                if (open) collapse(); else setOpen(true);
            }}>
                {breadcrumb(a, b)}
                <JuIconButton label="交换 A / B" title="交换 A / B" disabled={work.busy || pending}
                    onClick={() => { setMenu(undefined); a.replace(b.source); b.replace(a.source); }}><ArrowLeftRight size={17} /></JuIconButton>
                {breadcrumb(b, a)}
                <button type="button" className={compareStyles.sourceToggle} ref={toggle} aria-label="设置对比来源"
                    aria-expanded={open} onClick={() => open ? collapse() : setOpen(true)}><ChevronDown size={16} /></button>
            </div>
            <div className={compareStyles.sources} hidden={!open}>
                <ObjectsPicker model={a} other={b} busy={work.busy} />
                <ObjectsPicker model={b} other={a} busy={work.busy} />
            </div>
        </div>
        <div className={compareStyles.compareBar}>
            {selected ? <>
                <div className={compareStyles.destination}>执行库<JuInput label="执行库" labelHidden value={destination}
                    onChange={event => setDestination(event.currentTarget.value)} maxLength={64} /></div>
                <span className={compareStyles.changeCount} aria-live="polite">已选 {picked.length} 个对象 · {selected.size} / {available.length} 项变更</span>
                {invalid ? <MysqlNotice level="error" text="请输入有效的执行库名称" />
                    : issues.size ? <MysqlNotice level="error" text={[...issues.values()].join("\n")} />
                    : work.error && <MysqlNotice level="error" text={work.error} />}
                <JuButton variant="outline" onClick={cancelSelection}>取消</JuButton>
                <JuButton disabled={invalid || !!issues.size || !selected.size || work.busy || pending} onClick={generate}>确认</JuButton>
            </> : work.busy ? <><JuButton variant="outline" onClick={work.cancel}><Square size={13} />取消任务</JuButton>
                <span role="status">{work.status}</span></> : <>
                {!output && <JuButton disabled={!ready || pending} onClick={run}><Play size={14} />开始对比</JuButton>}
                {work.error && <MysqlNotice text={work.error} level="error" />}
                {!output ? <span data-warning={ready && !second && first > 0}>{hint}</span> : <>
                    {Object.entries(statuses).map(([value, label]) =>
                        <JuButton key={value} variant="ghost" size="compact" data-status={value} aria-pressed={filter === value}
                            onClick={() => { collapse(); setFilter(filter === value ? "different" : value); }}>
                            {label} {rows.filter(row => row.status === value).length}
                        </JuButton>)}
                    <JuButton disabled={!available.length || pending} onClick={startSelection}>生成 A → B DDL</JuButton>
                </>}
            </>}
        </div>
        {output ? <CompareResults result={output} filter={selected ? "different" : filter} setFilter={setFilter}
            selection={selected && changes ? { selected, changes, issues, update: keys => {
                work.setError("");
                setSelected(keys);
            } } : undefined} /> :
            <JuEmptyState title={work.busy ? work.status : work.error ? "操作失败" : ready ? "已选择对比范围" : "尚未选择对比范围"}
                description={work.error || (ready ? "开始对比后，在这里查看结构差异。" : "展开上方来源设置，选择当前结构和目标结构。")}
                action={!open && !ready && !work.busy && <JuButton variant="outline" onClick={() => {
                    setOpen(true);
                    toggle.current?.focus();
                }}>设置对比来源</JuButton>} />}
        {generated && selected && <PlanDialog sql={generated} schema={schema} count={selected.size} work={work}
            onClose={() => setGenerated("")} />}
    </div>;
}
