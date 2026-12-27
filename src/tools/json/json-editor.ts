import { useEffect, useRef, useState } from "react";
import type * as monaco from "monaco-editor/editor/editor.api.js";
import JsonWorker from "./transform.worker?worker";
import type { Request, Transform, inspect, transform } from "./transform";
import { writeClipboardText } from "../../sdk/system/clipboard";
import { useOperation } from "../../sdk/operation";

type Editor = monaco.editor.IStandaloneCodeEditor;
type Result = ReturnType<typeof transform>;
type Diagnostics = ReturnType<typeof inspect>;

function runInDedicatedWorker(input: string, signal: AbortSignal): Promise<Diagnostics>;
function runInDedicatedWorker(input: Request, signal: AbortSignal): Promise<Result>;
function runInDedicatedWorker(input: string | Request, signal: AbortSignal) {
    return new Promise<Result | Diagnostics>((resolve, reject) => {
        signal.throwIfAborted();
        const worker = new JsonWorker();
        function stop() {
            signal.removeEventListener("abort", cancel);
            worker.terminate();
        }
        function cancel() {
            stop();
            reject(signal.reason);
        }
        signal.addEventListener("abort", cancel);
        worker.onmessage = ({ data }) => {
            stop();
            if (data.error) reject(new Error(data.error));
            else resolve(data.value);
        };
        worker.onerror = () => {
            stop();
            reject(new Error("无法运行 JSON 处理任务。"));
        };
        worker.postMessage(input);
    });
}

function monitor(editor: Editor, report: (state: string) => void, api: typeof monaco) {
    const model = editor.getModel()!;
    let request: AbortController;
    let timer: number;
    function check() {
        request?.abort();
        window.clearTimeout(timer);
        const { signal } = request = new AbortController();
        timer = window.setTimeout(async () => {
            try {
                const { duplicates, error } = await runInDedicatedWorker(model.getValue(), signal);
                if (signal.aborted) return;
                api.editor.setModelMarkers(model, "juju.keys", duplicates.slice(0, 500).map(({ start, end }) => ({
                    ...api.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
                    message: "同一个对象中存在重复键。", severity: api.MarkerSeverity.Warning,
                })));
                report(error || (duplicates.length ? `${duplicates.length} 个重复键` : "JSON 有效"));
            } catch {
                if (!signal.aborted) report("JSON 检查失败");
            }
        }, 200);
    }
    check();
    const changes = model.onDidChangeContent(check);
    editor.onDidDispose(() => {
        changes.dispose();
        request.abort();
        window.clearTimeout(timer);
    });
}

const contextActions = [
    ["Format", "格式化选中内容"], ["DecodeAll", "解析当前嵌套 JSON"],
    ["Serialize", "序列化当前值"], ["Deserialize", "反序列化当前值"],
    ["CopyPath", "复制 JSON 路径"], ["CopyValue", "复制当前值"], ["CopyKey", "复制当前键名"],
] as const;

export function useJsonEditor(indent: number, compareMode: boolean) {
    const editorRef = useRef<Editor | null>(null);
    const apiRef = useRef<typeof monaco | null>(null);
    const task = useRef<AbortController | null>(null);
    const [diagnosis, report] = useState("正在检查…");
    const [notice, notify] = useState("");
    const [busy, setBusy] = useState(false);
    useOperation({ active: busy, kind: "interaction", cancel: () => task.current?.abort() });
    useEffect(() => () => task.current?.abort(), [compareMode]);
    useEffect(() => {
        if (!notice) return;
        const timer = window.setTimeout(() => notify(""), 5000);
        return () => window.clearTimeout(timer);
    }, [notice]);

    async function process<T>(fn: (signal: AbortSignal) => Promise<T>) {
        task.current?.abort();
        const controller = new AbortController();
        task.current = controller;
        setBusy(true);
        notify("");
        try {
            return await fn(controller.signal);
        } catch (error) {
            if (!controller.signal.aborted) notify(error instanceof Error ? error.message : String(error));
        } finally {
            if (task.current === controller) {
                task.current = null;
                setBusy(false);
            }
        }
    }

    function convert(action: Transform, atCursor = false, pointer?: monaco.IPosition) {
        return process(async signal => {
            const editor = editorRef.current;
            const model = editor?.getModel();
            const api = apiRef.current;
            if (!editor || !model || !api || editor.getOption(api.editor.EditorOption.readOnly)) return;
            const selections = editor.getSelections() ?? [];
            if (selections.length !== 1) throw new Error("请只选择一个 JSON 值。");
            const range = selections[0];
            const selection = !range.isEmpty() && (!atCursor || action === "Format") ? {
                start: model.getOffsetAt(range.getStartPosition()), end: model.getOffsetAt(range.getEndPosition()),
            } : undefined;
            const cursor = atCursor && !selection ? model.getOffsetAt(pointer ?? range.getPosition()) : undefined;
            const source = model.getValue();
            const version = model.getVersionId();
            const { text, start, end, message } = await runInDedicatedWorker({ source, selection, cursor, action, indent, eol: model.getEOL() }, signal);
            if (signal.aborted || editorRef.current !== editor || editor.getModel() !== model) return;
            if (version !== model.getVersionId()) throw new Error("文档已更改，已取消本次操作。");
            if (action.startsWith("Copy")) {
                await writeClipboardText(text);
                if (signal.aborted || editorRef.current !== editor) return;
                editor.focus();
                notify("已复制");
                return;
            }
            editor.focus();
            if (text === source.slice(start, end)) {
                notify(message || "内容无需更改");
                return;
            }
            const target = api.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end));
            editor.pushUndoStop();
            const changed = editor.executeEdits("juju.json", [{ range: target, text }], edits => {
                if (!selection && !atCursor) return null;
                return edits.map(edit => api.Selection.fromRange(edit.range, api.SelectionDirection.LTR));
            });
            editor.pushUndoStop();
            if (!changed) throw new Error("未能应用 JSON 转换。");
            notify(`${message || "已转换"} · Ctrl+Z 撤销`);
        });
    }
    const commands = useRef(convert);
    useEffect(() => { commands.current = convert; });
    function attach(editor: Editor, api: typeof monaco) {
        apiRef.current = api;
        editorRef.current = editor;
        report("正在检查…");
        monitor(editor, report, api);
        let pointer: monaco.IPosition | undefined;
        editor.onContextMenu(event => { pointer = event.target.position ?? undefined; });
        editor.onDidChangeModelContent(() => { pointer = undefined; notify(""); });
        editor.onDidChangeCursorPosition(() => { pointer = undefined; });
        const actions = contextActions.map(([action, label], index) => editor.addAction({
            id: `juju.json.${action}`, label,
            precondition: action === "Format" ? "editorHasSelection" : undefined,
            contextMenuGroupId: index < 4 ? "2_json" : "3_json_copy", contextMenuOrder: index,
            run: () => commands.current(action, true, pointer),
        }));
        editor.onDidDispose(() => {
            actions.forEach(action => action.dispose());
            if (editorRef.current === editor) {
                editorRef.current = null;
                task.current?.abort();
                notify("");
            }
        });
    }
    function compare(a: string, b: string) {
        return process(async signal => {
            const normalize = (source: string) => runInDedicatedWorker({ source, action: "Structure", indent }, signal);
            const left = await normalize(a);
            const right = await normalize(b);
            return [left.text, right.text] as [string, string];
        });
    }
    return { editorRef, attach, convert, compare, diagnosis, notice: busy ? "正在处理… Esc 取消" : notice };
}
