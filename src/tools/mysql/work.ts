import { useCallback, useEffect, useRef, useState } from "react";
import { toolCloseCoordinator } from "../../services/tool-close";
import { useOperation } from "../../sdk/operation";

export interface Work {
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
            await action({
                signal: work.abort.signal,
                progress: setStatus,
                committing() { work.committing = true; setCommitting(true); },
            });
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
    useEffect(() => toolCloseCoordinator.register("mysql-work", () => {
        if (active.current?.committing) return false;
        cancel();
        return true;
    }), [cancel]);
    return { run, cancel, status, error, setError, busy, committing };
}

export type MysqlWork = ReturnType<typeof useMysqlWork>;
