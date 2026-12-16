import { useState } from "react";
import { JuBadge, JuButton, JuCheckbox, JuConfirmDialog, JuDialog, JuInput, JuScrollArea } from "../../components/ju";
import { toolClient } from "../../sdk/ui";
import { renderPlan, type Comparison } from "./compare";
import type { Result } from "./ComparePane";
import { useClipboardCopy } from "./useClipboardCopy";
import manifest from "./manifest.json";
import type { MysqlWork } from "./work";

const files = toolClient(manifest.id);

export function PlanDialog({ output, initial, work, calculate, onClose }: {
    output: Result; initial: Comparison; work: MysqlWork;
    calculate: (schema: string, signal: AbortSignal) => Promise<Comparison>; onClose: () => void;
}) {
    const [schema, setSchema] = useState(output.a.schema);
    const [included, setIncluded] = useState(() => new Set(initial.steps.filter(step => step.risk === "ready").map(step => step.id)));
    const [preview, setPreview] = useState<ReturnType<typeof renderPlan>>();
    const { copyText, copyError } = useClipboardCopy();
    const risks = initial.steps.filter(step => step.risk === "review" && included.has(step.id));
    const destination = schema.trim();
    const invalid = !destination || [...destination].length > 64 || destination.includes("\0");
    const generate = () => void work.run("生成 SQL 预览", async ({ signal }) => {
        const comparison = destination === output.a.schema ? initial : await calculate(destination, signal);
        const source = (side: Result["a"]) => `${side.source} (${side.completedAt}, ${side.server.version})`;
        const excluded = new Set(comparison.steps.filter(step => !included.has(step.id)).map(step => step.id));
        setPreview(renderPlan(comparison, included, destination, `A：${source(output.a)}\nB：${source(output.b)}`, excluded));
    });
    const trigger = <JuButton disabled={invalid || work.busy || !included.size} onClick={risks.length ? undefined : generate}>生成 SQL 预览</JuButton>;
    return <JuDialog open className="mysql-dialog mysql-plan" title={preview ? "A → B SQL 预览" : "生成 A → B DDL"}
        onOpenChange={open => { if (!open && !work.busy) onClose(); }}
        footer={<>
            <JuButton variant="outline" disabled={work.busy} onClick={onClose}>返回差异</JuButton>
            {preview ? <>
                <JuButton variant="outline" disabled={work.busy} onClick={() => setPreview(undefined)}>调整变更</JuButton>
                <JuButton variant="outline" disabled={work.busy} onClick={() => void copyText(preview.text)}>复制 SQL</JuButton>
                <JuButton disabled={work.busy} onClick={() => void work.run("导出 SQL", async () => {
                    await files.exportText(`${manifest.id}-a-to-b.sql`, "sql", preview.text);
                })}>导出 SQL</JuButton>
            </> : risks.length ? <JuConfirmDialog trigger={trigger} title="确认加入风险 SQL"
                description={`执行库：${destination}。确认纳入：${risks.map(step => step.label).join("、")}。`}
                onConfirm={generate} /> : trigger}
        </>}>
        {(work.error || copyError) && <p role="alert">{work.error || copyError}</p>}
        {preview ? <>
            <p>执行库：{destination} · {preview.executable} 个可执行步骤 · {preview.omitted} 个未纳入步骤</p>
            <JuScrollArea className="mysql-sql"><pre>{preview.text}</pre></JuScrollArea>
        </> : <>
            <JuInput label="执行库" value={schema} disabled={work.busy} error={invalid ? "请输入有效的执行库名称" : undefined}
                onChange={event => setSchema(event.currentTarget.value)} />
            <p>选择需要生成的变更 · 已选 {included.size} / {initial.steps.length}</p>
            {initial.steps.map(step => <div className="mysql-plan-step" key={step.id}>
                <JuCheckbox label={step.label} disabled={work.busy || step.risk === "blocked"} checked={included.has(step.id)}
                    onCheckedChange={checked => {
                        const next = new Set(included);
                        if (checked) next.add(step.id);
                        else next.delete(step.id);
                        setIncluded(next);
                    }} />
                {step.risk !== "ready" && <JuBadge variant={step.risk === "review" ? "warning" : "destructive"}>
                    {step.risk === "review" ? "需确认" : "无法生成"}
                </JuBadge>}
                {step.reason && <small>{step.reason}</small>}
            </div>)}
        </>}
    </JuDialog>;
}
