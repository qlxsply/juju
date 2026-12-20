import { clsx } from "clsx";
import mysql from "./mysql.module.css";
import compareStyles from "./compare.module.css";
import { JuButton, JuDialog, JuScrollArea } from "../../components/ju";
import { toolClient } from "../../sdk/ui";
import { useClipboardCopy } from "./useClipboardCopy";
import manifest from "./manifest.json";
import type { MysqlWork } from "./work";

const files = toolClient(manifest.id);

export function PlanDialog({ sql, schema, count, work, onClose }: {
    sql: string; schema: string; count: number; work: MysqlWork; onClose: () => void;
}) {
    const { copyText, copyError } = useClipboardCopy();
    return <JuDialog open className={clsx(mysql.dialog, compareStyles.plan)} title="A → B DDL"
        description={`执行库：${schema} · ${count} 项变更`}
        onOpenChange={open => { if (!open && !work.busy) onClose(); }}
        footer={<>
            <JuButton variant="outline" disabled={work.busy} onClick={onClose}>返回调整</JuButton>
            <JuButton variant="outline" disabled={work.busy} onClick={() => void copyText(sql)}>复制 SQL</JuButton>
            <JuButton disabled={work.busy} onClick={() => void work.run("导出 SQL", async () => {
                await files.exportText(`${manifest.id}-a-to-b.sql`, "sql", sql);
            })}>导出 SQL</JuButton>
        </>}>
        {(work.error || copyError) && <p role="alert">{work.error || copyError}</p>}
        <JuScrollArea className={mysql.sql}><pre>{sql}</pre></JuScrollArea>
    </JuDialog>;
}
