import { useCallback, useEffect, useRef, useState } from "react";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";
import { useOperation } from "../../sdk/operation";
import { operation, type Trace } from "../../sdk/diagnostics";

const operations: Record<string, string> = {
    "采集结构": "compare", "采集数据库结构": "backup", "保存连接": "connection.save",
    "删除连接": "connection.delete", "保存目录信息": "folder.save", "导出结构定义": "export",
    "删除本地备份目录": "backup.delete", "导出 SQL": "ddl.export", "读取连接与备份目录": "catalog",
    "重新读取连接文档": "connection.reload",
};

export interface Work {
    trace: Trace;
    signal: AbortSignal;
    progress: (value: string) => void;
    committing: () => void;
}

export function useMysqlWork() {
    const [busy, setBusy] = useState(false);
    const [committing, setCommitting] = useState(false);
    const [status, setStatus] = useState("就绪");
    const [error, setError] = useState("");
    const active = useRef<{ abort: AbortController; committing: boolean } | null>(null);
    const run = useCallback(async (message: string, action: (work: Work) => Promise<void>) => {
        if (active.current) return;
        const work = { abort: new AbortController(), committing: false };
        active.current = work;
        setBusy(true);
        setError("");
        setStatus(message);
        try {
            await operation(`mysql.${operations[message] ?? "task"}`, trace => action({
                trace,
                signal: work.abort.signal,
                progress: setStatus,
                committing() { work.committing = true; setCommitting(true); },
            }), { signal: work.abort.signal, thresholdMs: 5000 });
            setStatus(work.abort.signal.aborted ? "已取消" : "完成");
        } catch (error) {
            setStatus(work.abort.signal.aborted ? "已取消" : "操作失败");
            if (!work.abort.signal.aborted) setError(error instanceof Error ? error.message : String(error));
        } finally {
            active.current = null;
            setCommitting(false);
            setBusy(false);
        }
    }, []);
    const cancel = useCallback(() => {
        if (!active.current?.committing) active.current?.abort.abort();
    }, []);
    useOperation({ active: busy, kind: "task", cancel });
    useEffect(() => toolCloseCoordinator.register("mysql-work", reason => {
        if (reason === "evict") return !active.current;
        if (active.current?.committing) return false;
        cancel();
        return true;
    }), [cancel]);
    return { run, cancel, status, error, setError, busy, committing };
}

export type MysqlWork = ReturnType<typeof useMysqlWork>;
