import { useEffect, useRef, useState } from "react";
import { registerOperation } from "../../sdk/operation";
import { writeClipboardText } from "../../sdk/system/clipboard";

export function useClipboardCopy() {
    const [error, setError] = useState("");
    const [feedback, setFeedback] = useState<{ key: string; success: boolean }>();
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), []);
    useEffect(() => {
        if (!error) return;
        const timer = setTimeout(() => setError(""), 4000);
        return () => clearTimeout(timer);
    }, [error]);

    useEffect(() => {
        if (!feedback) return;
        const timer = setTimeout(() => setFeedback(undefined), 1500);
        return () => clearTimeout(timer);
    }, [feedback]);

    const copyText = async (source: string | ((signal: AbortSignal) => Promise<string>), feedbackKey?: string) => {
        request.current?.abort();
        request.current = new AbortController();
        const controller = request.current;
        const { signal } = controller;
        setError("");
        setFeedback(undefined);
        const finish = (message?: string) => {
            if (signal.aborted) return;
            if (feedbackKey) setFeedback({ key: feedbackKey, success: message === undefined });
            else if (message) setError(message);
        };
        let text: string;
        const unregister = registerOperation(() => controller.abort(), "task");
        signal.addEventListener("abort", unregister, { once: true });
        try {
            text = typeof source === "string" ? source : await source(signal);
        } catch (error) {
            finish(error instanceof Error ? error.message : String(error));
            return;
        } finally { unregister(); }
        if (signal.aborted) return;
        try {
            await writeClipboardText(text);
            finish();
        } catch {
            finish("复制失败，请检查剪贴板是否可用。");
        }
    };
    return { copyText, copyError: error, copyFeedback: feedback };
}
