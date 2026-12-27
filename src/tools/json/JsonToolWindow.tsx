import { clsx } from "clsx";
import styles from "./json.module.css";
import editorStyles from "./editor.module.css";
import { isDesktop, onAppEvent, onWindowEvent, focusToolWindow, openSettingsWindow } from "../../sdk/windows/host";
import { writeClipboardText } from "../../sdk/system/clipboard";
import { operation } from "../../sdk/diagnostics";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
import {
    Columns2,
    ChevronsDown,
    ChevronsUp,
    Copy,
    Layers,
    Quote,
    FileText,
    Search,
    WandSparkles,
} from "lucide-react";
import type * as monaco from "monaco-editor/editor/editor.api.js";
import { JuLoading } from "../../components/ju/JuLoading";
import { WindowActions } from "../../components/shell/WindowFrame";
import { JuActionIcon, JuButton, JuIconButton, JuScrollArea, JuSplitButton, JuTooltip } from "../../components/ju";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";
import { useWindowPhase } from "../../sdk/windows/lifecycle";
import { matchesShortcut, shortcutIsEnabled } from "../../sdk/config/shortcuts";
import { useThemeStore } from "../../design-system/theme-store";
import { registerOperation, useOperation } from "../../sdk/operation";
import { InputPrimitive } from "../../components/ui/input";
import type { ImportedText } from "../../sdk/ui";
import type { JsonDocument, JsonDocumentSnapshot } from "./documents";
import { commandsFor, defaults, jsonShortcutConflicts, refreshShortcut, shortcutLabels, type JsonCommand } from "./preferences";
import { useJsonEditor } from "./json-editor";
import { blockEditorShortcut, monacoShortcuts } from "./editor-shortcuts";
import {
    chooseJsonImportFiles,
    copyJsonDocumentFile,
    documents as library,
    loadJsonSettings,
    readJsonFileDrop,
    settingsChangedEvent,
} from "./client";

type Status = "已保存" | "有未保存更改" | "正在保存…" | "保存失败" | "外部修改冲突" | "已复制文件";

const editorCommands = commandsFor("editor");
const listCommands = commandsFor("list");
const compareCommands = commandsFor("compare");

export function JsonToolWindow() {
    const [runtime, setRuntime] = useState<typeof import("./editor-runtime")>();
    const [runtimeError, setRuntimeError] = useState("");
    const [attempt, setAttempt] = useState(0);
    const [mountedDocument, setMountedDocument] = useState<string>();
    useEffect(() => {
        let active = true;
        void import("./editor-runtime").then(module => {
            if (active) setRuntime(module);
        }, reason => {
            if (active) setRuntimeError(`编辑器加载失败：${String(reason)}`);
        });
        return () => { active = false; };
    }, [attempt]);
    const theme = useThemeStore(state => state.mode);
    const [jsonSettings, setJsonSettings] = useState(defaults);
    const { indentSize, autosaveDelayMilliseconds: autosaveDelay } = jsonSettings;
    const [documents, setDocuments] = useState<JsonDocument[]>([]);
    const [current, setCurrent] = useState<JsonDocumentSnapshot | null>(null);
    const editorReady = !!current && current.document.id === mountedDocument;
    const [content, setContent] = useState("");
    const [status, setStatus] = useState<Status>("已保存");
    const [search, setSearch] = useState("");
    const [error, setError] = useState("");
    const initializing = !editorReady && !error && !runtimeError;
    const [renameId, setRenameId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const [renameError, setRenameError] = useState("");
    const [compareMode, setCompareMode] = useState(false);
    const [compareA, setCompareA] = useState<string | null>(null);
    const [compareB, setCompareB] = useState<string | null>(null);
    const [diff, setDiff] = useState<[string, string] | null>(null);
    const [structural, setStructural] = useState(false);
    const { editorRef, attach, convert, compare, diagnosis, notice } = useJsonEditor(indentSize, compareMode);
    const [draggedId, setDraggedId] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
    const [cursor, setCursor] = useState({ line: 1, column: 1 });
    const [selectionCount, setSelectionCount] = useState({ characters: 0, lineBreaks: 0 });
    const saveTimer = useRef<number | undefined>(undefined);
    const saving = useRef<Promise<boolean> | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const renameSession = useRef(0);
    const renameSaving = useRef(false);
    const unfoldDepth = useRef(0);
    const contentRef = useRef(content);
    const currentRef = useRef(current);
    const selectionRequest = useRef(0);
    const compareRequest = useRef(0);
    const navigationTarget = useRef<string | null>(null);
    const dragCleanup = useRef<(() => void) | null>(null);
    const suppressDragClick = useRef(false);
    const shortcutMap = jsonSettings.shortcuts;
    const shortcutConflicts = useMemo(() => ({
        editor: jsonShortcutConflicts(shortcutMap, "editor"),
        list: jsonShortcutConflicts(shortcutMap, "list"),
        compare: jsonShortcutConflicts(shortcutMap, "compare"),
    }), [shortcutMap]);
    const shortcutLabel = (command: string, context: keyof typeof shortcutConflicts = compareMode ? "compare" : "list") => {
        const shortcut = shortcutMap[command as JsonCommand];
        return shortcut && shortcutIsEnabled(shortcutConflicts[context], command) ? shortcut : "";
    };
    const tooltip = (child: ReactElement, label: string, command?: string, side: "top" | "bottom" = "top") => {
        const shortcut = command ? shortcutLabel(command) : "";
        if (side === "bottom" && !shortcut) return child;
        return <JuTooltip content={side === "bottom" ? shortcut : shortcut ? `${label} · ${shortcut}` : label} side={side}>{child}</JuTooltip>;
    };

    useEffect(() => { contentRef.current = content; }, [content]);
    useEffect(() => { currentRef.current = current; }, [current]);
    useEffect(() => {
        let active = true;
        let request = 0;
        const refresh = () => {
            const id = ++request;
            void loadJsonSettings().then(settings => {
                if (active && id === request) setJsonSettings(settings);
            }).catch((error: unknown) => { if (active && id === request) setError(String(error)); });
        };
        refresh();
        const stop = isDesktop() ? onAppEvent(settingsChangedEvent, refresh) : undefined;
        return () => { active = false; void stop?.then(unlisten => unlisten()); };
    }, []);

    const refresh = useCallback(async (preferredId?: string) => {
        const request = ++selectionRequest.current;
        const rows = await library.list();
        const previous = currentRef.current;
        const dirty = () => saving.current !== null || (previous !== null && contentRef.current !== previous.content);
        if (request !== selectionRequest.current) return;
        if (dirty()) {
            setDocuments(rows);
            return;
        }
        const documents = rows.length ? rows : [(await library.create()).document];
        if (request !== selectionRequest.current) return;
        setDocuments(documents);
        const selected = documents.find((item) => item.id === preferredId) ?? documents[0];
        const snapshot = await library.open(selected.id);
        if (request !== selectionRequest.current || dirty()) return;
        navigationTarget.current = selected.id;
        unfoldDepth.current = 0;
        currentRef.current = snapshot;
        contentRef.current = snapshot.content;
        setCurrent(snapshot);
        setContent(snapshot.content);
        setStatus("已保存");
    }, []);

    const phase = useWindowPhase();
    useEffect(() => {
        if (phase !== "active") return;
        let active = true;
        void Promise.resolve().then(() => { if (active) return refresh(currentRef.current?.document.id); }).catch((reason: unknown) => {
            if (active) setError(`初始化 JSON 文档失败：${String(reason)}`);
        });
        return () => {
            active = false;
        };
    }, [phase, refresh]);

    const visibleDocuments = useMemo(
        () => documents.filter((item) => item.fileName.toLowerCase().includes(search.trim().toLowerCase())),
        [documents, search],
    );

    const save = useCallback(async (force = false, automatic = false) => {
        while (saving.current) {
            if (!(await saving.current) && !force) return false;
        }
        const snapshot = currentRef.current;
        if (!snapshot) return false;
        const submitted = contentRef.current;
        if (!force && submitted === snapshot.content) return true;
        setStatus("正在保存…");
        const write = (async () => {
            try {
                const revision = await operation(force ? "json.overwrite" : automatic ? "json.autosave" : "json.save",
                    trace => library.save(snapshot.document.id, submitted, force ? undefined : snapshot.revision, trace),
                    { thresholdMs: 300, source: automatic ? "scheduler" : undefined });
                if (currentRef.current?.document.id !== snapshot.document.id) return false;
                const next = { document: currentRef.current.document, content: submitted, revision };
                currentRef.current = next;
                setCurrent(next);
                const clean = contentRef.current === submitted;
                setStatus(clean ? "已保存" : "有未保存更改");
                setError("");
                return clean;
            } catch (reason) {
                const message = String(reason);
                setStatus(message.includes("外部修改") ? "外部修改冲突" : "保存失败");
                setError(message);
                return false;
            }
        })();
        saving.current = write;
        try {
            return await write;
        } finally {
            if (saving.current === write) saving.current = null;
        }
    }, []);

    const imports = useRef(0);
    const importFiles = useCallback(async (read: () => Promise<ImportedText[]>) => {
        imports.current++;
        try {
            const files = await read();
            if (!files.length) return;
            if (currentRef.current && contentRef.current !== currentRef.current.content && !(await save())) return;
            const imported = await library.import(files);
            setSearch("");
            listRef.current?.closest(".ju-scroll-viewport")?.scrollTo(0, 0);
            await refresh(imported.at(-1)?.id);
        } catch (reason) {
            setError(`导入失败：${String(reason)}`);
        } finally {
            imports.current--;
        }
    }, [refresh, save]);

    useEffect(() => {
        if (!isDesktop() || compareMode) return;
        let active = true;
        const stop = onWindowEvent("app:tool-files-dropped", () => {
            if (!active) return;
            void importFiles(readJsonFileDrop);
        });
        return () => { active = false; void stop.then(unlisten => unlisten()); };
    }, [compareMode, importFiles]);

    useEffect(() => {
        if (!current || status !== "有未保存更改") return;
        if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => void save(false, true), Math.max(100, autosaveDelay));
        return () => {
            if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
        };
    }, [autosaveDelay, content, current, save, status]);

    useEffect(() => toolCloseCoordinator.register("json", async (reason) => {
        if (reason === "evict" && (renameId || library.busy)) return false;
        if (imports.current || renameSaving.current || saving.current) return false;
        if (library.busy) {
            await library.waitForIdle();
            if (imports.current || renameSaving.current || saving.current) return false;
        }
        if (!currentRef.current || currentRef.current.content === contentRef.current) return true;
        if (reason === "evict") return false;
        if (await save()) return true;
        if (reason !== "window" && isDesktop()) {
            await focusToolWindow();
        }
        const discard = window.confirm("文档尚未保存，仍要关闭 JSON 工具吗？");
        if (discard && reason === "window" && currentRef.current) {
            const saved = currentRef.current.content;
            contentRef.current = saved;
            setContent(saved);
            setStatus("已保存");
            setError("");
        }
        return discard;
    }), [renameId, save]);

    useEffect(() => {
        if (phase !== "active" || !current || status !== "已保存") return;
        let active = true;
        const timer = window.setInterval(() => {
            if (library.busy || imports.current) return;
            void library.open(current.document.id).then((snapshot) => {
                if (!active || currentRef.current?.document.id !== snapshot.document.id
                    || currentRef.current.revision === snapshot.revision || saving.current
                    || currentRef.current.content !== contentRef.current) return;
                currentRef.current = snapshot;
                contentRef.current = snapshot.content;
                setCurrent(snapshot);
                setContent(snapshot.content);
                setStatus("已保存");
                setError("");
            }).catch(() => undefined);
        }, 700);
        return () => { active = false; window.clearInterval(timer); };
    }, [current, phase, status]);

    const selectDocument = async (document: JsonDocument) => {
        if (compareMode && compareA && compareB && document.id !== compareA && document.id !== compareB) return;
        const request = ++selectionRequest.current;
        navigationTarget.current = document.id;
        cancelRename();
        if (current && status !== "已保存" && !(await save())) {
            if (status === "外部修改冲突" && window.confirm("文件已被外部修改。确定覆盖磁盘版本并切换文档吗？")) {
                if (!(await save(true))) {
                    if (request === selectionRequest.current) navigationTarget.current = currentRef.current?.document.id ?? null;
                    return;
                }
            } else {
                if (request === selectionRequest.current) navigationTarget.current = currentRef.current?.document.id ?? null;
                return;
            }
        }
        if (request !== selectionRequest.current) return;
        if (compareMode) {
            compareRequest.current++;
            setDiff(null);
            if (compareA === document.id) setCompareA(null);
            else if (compareB === document.id) setCompareB(null);
            else if (!compareA) setCompareA(document.id);
            else if (!compareB) setCompareB(document.id);
            return;
        }
        const submitted = contentRef.current;
        let snapshot: JsonDocumentSnapshot;
        try {
            snapshot = await library.open(document.id);
        } catch (reason) {
            if (request === selectionRequest.current) {
                navigationTarget.current = currentRef.current?.document.id ?? null;
                setError(`无法打开文档：${String(reason)}`);
            }
            return;
        }
        if (request !== selectionRequest.current || saving.current || submitted !== contentRef.current) return;
        setCurrent(snapshot);
        unfoldDepth.current = 0;
        currentRef.current = snapshot;
        contentRef.current = snapshot.content;
        setContent(snapshot.content);
        setStatus("已保存");
        setError("");
    };

    const create = async () => {
        if (current && status !== "已保存" && !(await save())) return;
        try {
            const snapshot = await library.create();
            cancelRename();
            await refresh(snapshot.document.id);
        } catch (reason) {
            setError(`新建文档失败：${String(reason)}`);
        }
    };

    const remove = async () => {
        if (!current || !window.confirm(`将“${current.document.fileName}”移入回收目录？`)) return;
        const visibleIndex = visibleDocuments.findIndex((item) => item.id === current.document.id);
        const list = visibleIndex >= 0 ? visibleDocuments : documents;
        const index = list.findIndex((item) => item.id === current.document.id);
        const nextId = list[index + 1]?.id ?? list[index - 1]?.id;
        try {
            await library.trash(current.document.id);
            if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
            currentRef.current = null;
            setCurrent(null);
            await refresh(nextId);
        } catch (reason) {
            setError(`删除文档失败：${String(reason)}`);
        }
    };

    const beginRename = (document = current?.document) => {
        if (!document) return;
        renameSession.current++;
        setRenameError("");
        setRenameId(document.id);
        setRenameValue(document.fileName.replace(/\.json$/i, ""));
    };

    const cancelRename = () => {
        renameSession.current++;
        setRenameId(null);
        setRenameError("");
    };

    const finishRename = async () => {
        if (!renameId || renameSaving.current) return;
        const session = renameSession.current;
        renameSaving.current = true;
        try {
            const renamed = await library.rename(renameId, renameValue);
            setDocuments((items) => items.map((item) => item.id === renamed.id ? renamed : item));
            if (currentRef.current?.document.id === renamed.id) {
                const snapshot = { ...currentRef.current, document: renamed };
                currentRef.current = snapshot;
                setCurrent(snapshot);
            }
            if (session !== renameSession.current) return;
            setRenameId(null);
            setRenameError("");
        } catch (reason) {
            if (session === renameSession.current) setRenameError(String(reason));
        } finally {
            renameSaving.current = false;
        }
    };

    const unfoldNextLevel = () => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return;
        const targetDepth = ++unfoldDepth.current;
        const lines: number[] = [];
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let line = 1; line <= model.getLineCount(); line++) {
            for (const character of model.getLineContent(line)) {
                if (inString) {
                    if (escaped) escaped = false;
                    else if (character === "\\") escaped = true;
                    else if (character === '"') inString = false;
                } else if (character === '"') inString = true;
                else if (character === "{" || character === "[") {
                    depth++;
                    if (depth === targetDepth) lines.push(line - 1);
                } else if (character === "}" || character === "]") depth = Math.max(0, depth - 1);
            }
        }
        if (lines.length) editor.trigger("juju", "editor.unfold", { levels: 1, selectionLines: lines });
    };

    const exitComparison = () => {
        compareRequest.current++;
        setDiff(null);
        setCompareMode(false);
        setCompareA(null);
        setCompareB(null);
        listRef.current?.focus();
    };
    useOperation({ active: compareMode, cancel: exitComparison });
    useOperation({ active: !!renameId, cancel: () => {
        if (renameSaving.current) return;
        cancelRename();
        listRef.current?.focus();
    } });

    const runCommand = (command: JsonCommand) => {
        if (compareMode && !compareCommands.includes(command)) return;
        switch (command) {
            case "New": void create(); break;
            case "Save": void save(); break;
            case "CopyText": {
                const editor = editorRef.current;
                const model = editor?.getModel();
                const selections = editor?.getSelections() ?? [];
                const selected = model && selections.some((selection) => !selection.isEmpty())
                    ? selections.filter((selection) => !selection.isEmpty()).map((selection) => model.getValueInRange(selection)).join("\n")
                    : contentRef.current;
                void copy(selected);
                break;
            }
            case "CopyFile": void downloadCurrent(); break;
            case "FoldAll": unfoldDepth.current = 0; void editorRef.current?.getAction("editor.foldAll")?.run(); break;
            case "UnfoldAll": void editorRef.current?.getAction("editor.unfoldAll")?.run(); break;
            case "UnfoldLevel": unfoldNextLevel(); break;
            case "StructureDiff":
            case "EnterDiff": {
                const structure = command === "StructureDiff";
                setStructural(structure);
                setDiff(null);
                if (compareMode) void startCompare(structure);
                else setCompareMode(true);
                break;
            }
            case "Rename": beginRename(); break;
            case "Delete": void remove(); break;
            default: void convert(command, ["CopyKey", "CopyValue", "CopyPath"].includes(command));
        }
    };

    useEffect(() => () => { dragCleanup.current?.(); }, []);

    const onEditorMount = (editor: monaco.editor.IStandaloneCodeEditor, api: typeof monaco) => {
        attach(editor, api);
        setMountedDocument(current?.document.id);
        editor.onDidChangeCursorPosition(({ position }) => setCursor({
            line: position.lineNumber,
            column: position.column,
        }));
        editor.onDidChangeCursorSelection(({ selection, secondarySelections }) => {
            const model = editor.getModel();
            let characters = 0;
            let lineBreaks = 0;
            if (model) {
                for (const range of [selection, ...secondarySelections]) {
                    characters += model.getValueLengthInRange(range, api.editor.EndOfLinePreference.LF);
                    lineBreaks += range.endLineNumber - range.startLineNumber;
                }
            }
            setSelectionCount({ characters, lineBreaks });
        });
    };

    const onDocumentListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.target instanceof HTMLInputElement) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            return;
        }
        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && visibleDocuments.length) {
            event.preventDefault();
            const currentIndex = visibleDocuments.findIndex((item) => item.id === (navigationTarget.current ?? current?.document.id));
            const offset = event.key === "ArrowDown" ? 1 : -1;
            void selectDocument(visibleDocuments[(currentIndex + offset + visibleDocuments.length) % visibleDocuments.length]);
            return;
        }
        if (event.key === "Enter" && current) {
            event.preventDefault();
            void selectDocument(current.document);
            return;
        }
        if (compareMode) return;
        for (const command of listCommands) {
            if (matchesShortcut(shortcutLabel(command), event.nativeEvent)) {
                event.preventDefault();
                runCommand(command);
                return;
            }
        }
    };

    const copy = async (value: string) => {
        try {
            await writeClipboardText(value);
            setError("");
        } catch (reason) {
            setError(`无法写入剪贴板：${String(reason)}`);
        }
    };

    const downloadCurrent = async () => {
        if (!current) return;
        if (isDesktop()) {
            if (status !== "已保存" && !(await save())) return;
            try {
                const saved = currentRef.current;
                if (saved?.document.id !== current.document.id) return;
                await copyJsonDocumentFile(saved.document.fileName);
                setError("");
                if (currentRef.current?.content === contentRef.current) setStatus("已复制文件");
            } catch (reason) {
                setError(`复制文件失败：${String(reason)}`);
            }
            return;
        }
        const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = current.document.fileName;
        anchor.click();
        URL.revokeObjectURL(url);
    };

    const startCompare = async (structure = structural) => {
        if (!compareA || !compareB || compareA === compareB) return;
        const request = ++compareRequest.current;
        try {
            if (current && status !== "已保存" && !(await save())) return;
            const [left, right] = await Promise.all([library.open(compareA), library.open(compareB)]);
            if (request !== compareRequest.current) return;
            const pair: [string, string] | undefined = structure ? await compare(left.content, right.content) : [left.content, right.content];
            if (request !== compareRequest.current || !pair) return;
            setDiff(pair);
            setError("");
        } catch (reason) {
            if (request === compareRequest.current) setError(`加载对比文档失败：${String(reason)}`);
        }
    };

    const reorder = async (sourceId: string, targetId: string, after: boolean) => {
        if (sourceId === targetId) return;
        const remaining = documents.filter((item) => item.id !== sourceId);
        const targetIndex = remaining.findIndex((item) => item.id === targetId);
        if (targetIndex < 0) return;
        try {
            setDocuments(await library.reorder(sourceId, targetIndex + (after ? 1 : 0)));
        } catch (reason) {
            setError(`调整文档顺序失败：${String(reason)}`);
        } finally {
            setDraggedId(null);
            setDropTarget(null);
        }
    };

    const handleDrop = async (event: DragEvent) => {
        event.preventDefault();
        if (compareMode) return;
        const files = Array.from(event.dataTransfer.files).filter((file) => file.name.toLowerCase().endsWith(".json"));
        if (!files.length) return;
        if (isDesktop()) {
            return;
        }
        await importBrowserFiles(files);
    };

    const reloadFromDisk = async (copyFirst: boolean) => {
        const current = currentRef.current;
        if (!current || saving.current) return;
        const submitted = contentRef.current;
        const request = ++selectionRequest.current;
        try {
            if (copyFirst) await writeClipboardText(submitted);
            const snapshot = await library.open(current.document.id);
            if (request !== selectionRequest.current || contentRef.current !== submitted || saving.current) return;
            currentRef.current = snapshot;
            contentRef.current = snapshot.content;
            setCurrent(snapshot);
            setContent(snapshot.content);
            setStatus("已保存");
            setError(copyFirst ? "当前编辑文本已复制，已重新加载磁盘版本。" : "");
        } catch (error) {
            setError(`无法重新加载文档：${String(error)}`);
        }
    };

    const importBrowserFiles = (files: File[]) =>
        importFiles(() => Promise.all(files.map(async file => ({ name: file.name, text: await file.text() }))));

    const startDocumentDrag = (event: React.MouseEvent, sourceId: string) => {
        if (event.button !== 0 || compareMode || renameId) return;
        dragCleanup.current?.();
        const startX = event.clientX;
        const startY = event.clientY;
        let dragging = false;
        let target: { id: string; after: boolean } | null = null;
        const move = (moveEvent: MouseEvent) => {
            if (!dragging && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5) return;
            if (!dragging) { dragging = true; setDraggedId(sourceId); }
            moveEvent.preventDefault();
            const row = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest<HTMLElement>("[data-document-id]");
            if (!row || !listRef.current?.contains(row) || row.dataset.documentId === sourceId) {
                target = null;
            } else {
                const rect = row.getBoundingClientRect();
                target = { id: row.dataset.documentId!, after: moveEvent.clientY >= rect.top + rect.height / 2 };
            }
            setDropTarget(target);
        };
        const cleanup = () => {
            unregister();
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
            window.removeEventListener("blur", cancel);
            dragCleanup.current = null;
        };
        const cancel = () => {
            cleanup();
            setDraggedId(null);
            setDropTarget(null);
        };
        const up = () => {
            cleanup();
            setDraggedId(null);
            setDropTarget(null);
            if (!dragging) return;
            suppressDragClick.current = true;
            window.setTimeout(() => { suppressDragClick.current = false; }, 0);
            if (target) void reorder(sourceId, target.id, target.after);
        };
        const unregister = registerOperation(cancel, "interaction");
        dragCleanup.current = cleanup;
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
        window.addEventListener("blur", cancel);
    };

    const refreshList = async () => {
        const request = ++selectionRequest.current;
        try {
            const rows = await library.list();
            if (request !== selectionRequest.current) return;
            const snapshot = currentRef.current;
            const retained = rows.find((item) => item.id === snapshot?.document.id);
            if (retained && snapshot) {
                setDocuments(rows);
                const next = { ...snapshot, document: retained };
                currentRef.current = next;
                setCurrent(next);
                return;
            }
            if (snapshot && contentRef.current !== snapshot.content
                && !window.confirm("当前文档已不存在，未保存的内容将丢失。仍要刷新并切换文档吗？")) return;
            const nextRows = rows.length ? rows : [(await library.create()).document];
            const next = await library.open(nextRows[0].id);
            if (request !== selectionRequest.current) return;
            setDocuments(nextRows);
            currentRef.current = next;
            contentRef.current = next.content;
            navigationTarget.current = next.document.id;
            unfoldDepth.current = 0;
            setCurrent(next);
            setContent(next.content);
            setStatus("已保存");
            setError("");
        } catch (reason) {
            setError(`刷新文件列表失败：${String(reason)}`);
        }
    };

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (initializing) return;
            const target = event.target;
            const context = compareMode ? "compare" : target instanceof Element && target.closest(".monaco-editor") ? "editor" : "list";
            const conflicts = shortcutConflicts[context];
            if (matchesShortcut(refreshShortcut.value, event)) {
                event.preventDefault();
                event.stopPropagation();
                if (!compareMode && shortcutIsEnabled(conflicts, refreshShortcut.id)) void refreshList();
            } else {
                if (compareMode) {
                    const compareCommand = compareCommands.find(id => matchesShortcut(shortcutLabel(id), event));
                    if (compareCommand) {
                        event.preventDefault();
                        event.stopPropagation();
                        runCommand(compareCommand);
                        return;
                    }
                    if (!(target instanceof Element) || !target.closest("input, textarea:not(.inputarea), select")) {
                        for (const command of Object.keys(shortcutMap)) {
                            if (!matchesShortcut(shortcutMap[command as JsonCommand], event)) continue;
                            event.preventDefault();
                            event.stopPropagation();
                            return;
                        }
                    }
                    return;
                }
                if (!(target instanceof Element) || listRef.current?.contains(target) || target.closest(".monaco-editor, input, textarea, select")) return;
                for (const command of listCommands) {
                    if (!matchesShortcut(shortcutLabel(command), event)) continue;
                    event.preventDefault();
                    runCommand(command);
                    return;
                }
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    });

    const importNativeFiles = async () => {
        if (!isDesktop()) {
            document.getElementById("json-import-input")?.click();
            return;
        }
        await importFiles(chooseJsonImportFiles);
    };

    const activeRenameSession = renameSession.current;
    const action = (command: JsonCommand, separator = false) => ({
        label: shortcutLabels[command], shortcut: shortcutLabel(command, compareMode ? "compare" : "editor"), separator, onClick: () => runCommand(command),
    });
    return (
        <div className={styles.toolWindow} onDragOver={(event) => { event.preventDefault(); if (compareMode) event.dataTransfer.dropEffect = "none"; }} onDrop={(event) => void handleDrop(event)}>
            <WindowActions>
                <div className={styles.toolbarActions} inert={!editorReady}>
                    <input id="json-import-input" type="file" accept=".json,application/json" multiple hidden onChange={(event) => {
                        const selected = Array.from(event.currentTarget.files ?? []);
                        if (!selected.length) return;
                        event.currentTarget.value = "";
                        void importBrowserFiles(selected);
                        event.currentTarget.value = "";
                    }} />
                    {compareMode ? <>
                        <JuSplitButton size="compact" label={structural ? "结构对比" : "文本对比"} icon={<Columns2 className="ju-icon" />}
                            primary={action(structural ? "StructureDiff" : "EnterDiff")}
                            alternatives={[action(structural ? "EnterDiff" : "StructureDiff")]} />
                        <JuButton disabled={!compareA || !compareB} onClick={() => void startCompare()}>开始对比</JuButton>
                        <JuButton variant="outline" disabled={!compareA || !compareB} onClick={() => { compareRequest.current++; setCompareA(compareB); setCompareB(compareA); setDiff((previous) => previous ? [previous[1], previous[0]] : null); }}>交换 AB</JuButton>
                        <JuButton variant="outline" disabled={!compareA && !compareB} onClick={() => { compareRequest.current++; setCompareA(null); setCompareB(null); setDiff(null); }}>重新选择</JuButton>
                        <JuButton variant="outline" onClick={exitComparison}>退出对比</JuButton>
                    </> : <>
                        <JuSplitButton size="compact" label="格式化" icon={<WandSparkles className="ju-icon" />} primary={action("Format")}
                            alternatives={[action("Minify"), action("SortAsc", true), action("SortDesc")]} />
                        <JuSplitButton size="compact" label="解析嵌套" icon={<Layers className="ju-icon" />} primary={action("DecodeAll")}
                            alternatives={[action("DecodeOnce")]} />
                        <JuSplitButton size="compact" label="序列化" icon={<Quote className="ju-icon" />} primary={action("Serialize")}
                            alternatives={[action("Deserialize")]} />
                        <span className={styles.toolDivider} />
                        {tooltip(<JuButton variant="outline" onClick={() => runCommand("FoldAll")}><ChevronsUp className="ju-icon" /> 折叠</JuButton>, "折叠", "FoldAll", "bottom")}
                        <JuSplitButton size="compact" label="展开" icon={<ChevronsDown className="ju-icon" />} primary={action("UnfoldAll")}
                            alternatives={[action("UnfoldLevel")]} />
                        <span className={styles.toolDivider} />
                        <JuSplitButton size="compact" label="复制" icon={<Copy className="ju-icon" />} primary={action("CopyText")}
                            alternatives={[action("CopyMinified"), action("CopySerialized"), action("CopyFile", true)]} />
                        <JuSplitButton size="compact" label="文本对比" icon={<Columns2 className="ju-icon" />} primary={action("EnterDiff")}
                            alternatives={[action("StructureDiff")]} />
                        <JuTooltip content="设置" side="bottom"><JuIconButton label="设置" size="compact" onClick={() => void openSettingsWindow("json")}><JuActionIcon name="sliders" /></JuIconButton></JuTooltip>
                    </>}
                </div>
            </WindowActions>
            <div className={styles.toolBody}>
                <aside className={styles.documentSidebar} inert={initializing}>
                    <div className={styles.fileHeading}>
                        <div className={styles.fileHeadingTitle}><strong>文件列表</strong><span>{documents.length} 个</span></div>
                        {compareMode ? <span className={styles.compareModeLabel}>对比模式</span> : <div className={styles.headingActions}>
                            <JuTooltip content={`刷新 · ${refreshShortcut.value}`} side="bottom"><JuIconButton label="刷新" size="compact" onClick={() => void refreshList()}><JuActionIcon name="refresh" /></JuIconButton></JuTooltip>
                            {tooltip(<JuIconButton label="新建文档" size="compact" onClick={() => void create()}><JuActionIcon name="add" /></JuIconButton>, "新建文档", "New")}
                        </div>}
                    </div>
                    <label className={styles.filter}><Search className="ju-icon" /><InputPrimitive aria-label="搜索文件" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder="搜索文件" /></label>
                    <JuScrollArea className={styles.documentsScroll} tabIndex={-1}>
                    <div ref={listRef} className={styles.documentList} tabIndex={-1} onKeyDown={onDocumentListKeyDown} onClickCapture={(event) => { if (suppressDragClick.current) { event.preventDefault(); event.stopPropagation(); suppressDragClick.current = false; } }}>
                        {visibleDocuments.map((document) => {
                            const slot = compareMode ? document.id === compareA ? "A" : document.id === compareB ? "B" : null : null;
                            const unavailable = compareMode && !!compareA && !!compareB && !slot;
                            return <div key={document.id} data-document-id={document.id} className={clsx(
                                styles.documentRow,
                                !compareMode && current?.document.id === document.id && styles.selected,
                                slot && styles.compareSelected,
                                unavailable && styles.compareUnavailable,
                                dropTarget?.id === document.id && (dropTarget.after ? styles.dropAfter : styles.dropBefore),
                                draggedId === document.id && styles.dragging,
                            )}
                                onMouseDown={(event) => startDocumentDrag(event, document.id)} onDragStart={(event) => event.preventDefault()}>
                                {renameId === document.id ? (
                                    <div className={styles.rename}><input aria-label="重命名文档" aria-invalid={!!renameError} autoFocus value={renameValue}
                                        onChange={(event) => { setRenameValue(event.currentTarget.value); setRenameError(""); }}
                                        onBlur={() => { if (renameSession.current === activeRenameSession && !renameError) void finishRename(); }}
                                        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void finishRename(); } }} />
                                        {renameError && <span role="alert">{renameError}</span>}</div>
                                ) : (
                                    <button className={styles.documentSelect} tabIndex={-1} aria-disabled={unavailable || undefined} onMouseDown={() => { if (renameId && renameId !== document.id) cancelRename(); }} onClick={() => { if (unavailable) return; listRef.current?.focus(); void selectDocument(document); }} onDoubleClick={() => { if (!compareMode) beginRename(document); }}>
                                        <FileText className="ju-icon" /><span>{document.fileName.replace(/\.json$/i, "")}</span>{slot && <span className={styles.compareBadge}>{slot}</span>}
                                    </button>
                                )}
                            </div>
                        })}
                    </div>
                    </JuScrollArea>
                    <div className={styles.sidebarActions}>
                        {tooltip(<JuIconButton label="导入文件" disabled={compareMode} onClick={() => void importNativeFiles()}><JuActionIcon name="importFile" /></JuIconButton>, "导入文件")}
                        {tooltip(<JuIconButton label="重命名文档" disabled={compareMode || !current} onClick={() => beginRename()}><JuActionIcon name="edit" /></JuIconButton>, "重命名文档", "Rename")}
                        {tooltip(<JuIconButton label="删除文档" disabled={compareMode || !current} onClick={() => void remove()}><JuActionIcon name="delete" /></JuIconButton>, "删除文档", "Delete")}
                    </div>
                </aside>
                    <main className={editorStyles.editorArea} onKeyDownCapture={event => {
                        if (event.defaultPrevented || !(event.target instanceof Element) || !event.target.closest(".monaco-editor")) return;
                         const command = !compareMode && editorCommands.find(id => matchesShortcut(shortcutLabel(id, "editor"), event.nativeEvent));
                         const allowed = monacoShortcuts.filter(item => shortcutIsEnabled(shortcutConflicts[compareMode ? "compare" : "editor"], item.id)).map(item => item.value);
                         if (command || blockEditorShortcut(event.nativeEvent, [], allowed)) {
                             event.preventDefault();
                             event.stopPropagation();
                             if (command) runCommand(command);
                        }
                    }}>
                    {error && (
                        <div role="alert" className={editorStyles.error}>
                            <span>{error}</span>
                            {status === "外部修改冲突" && current && (
                                <span className={editorStyles.conflictActions}>
                                    <JuButton size="compact" variant="outline" onClick={() => void reloadFromDisk(false)}>重新加载磁盘</JuButton>
                                    <JuButton size="compact" onClick={() => void save(true)}>确认覆盖</JuButton>
                                    <JuButton size="compact" variant="ghost" onClick={() => void reloadFromDisk(true)}>复制当前文本并重载</JuButton>
                                </span>
                            )}
                        </div>
                    )}
                    {compareMode && (diff && runtime ? (
                        <div className={editorStyles.diffView}>
                            <runtime.DiffEditor
                                height="100%"
                                keepCurrentOriginalModel
                                keepCurrentModifiedModel
                                onMount={editor => {
                                    const pair = editor.getModel();
                                    editor.onDidDispose(() => queueMicrotask(() => {
                                        pair?.original.dispose();
                                        pair?.modified.dispose();
                                    }));
                                }}
                                original={diff[0]}
                                modified={diff[1]}
                                language="json"
                                theme={theme === "dark" ? "vs-dark" : "vs"}
                                options={{
                                    readOnly: true, ignoreTrimWhitespace: false, automaticLayout: true,
                                    renderSideBySide: true, renderGutterMenu: false, renderMarginRevertIcon: false,
                                    minimap: { enabled: false },
                                }}
                            />
                        </div>
                    ) : (
                        <div className={editorStyles.compareEmpty} role="status">
                            <Columns2 size={28} aria-hidden="true" />
                            <p>{compareA && compareB ? "已选择两个文档，点击「开始对比」" : compareA || compareB ? "请再选择一个文档" : "请在左侧选择两个文档进行对比"}</p>
                        </div>
                    ))}
                    <div className={editorStyles.editorSession} hidden={compareMode}>
                            <div className={editorStyles.editorHeading}><strong>{current?.document.fileName ?? "正在加载…"}</strong><span>{diagnosis}</span></div>
                            {runtimeError ? <div role="alert">{runtimeError}
                                <JuButton onClick={() => { setRuntimeError(""); setAttempt(value => value + 1); }}>重试加载</JuButton>
                            </div> : runtime && current ? <runtime.Editor
                                loading={<JuLoading label="正在初始化编辑器" />}
                                key={current?.document.id}
                                height="100%"
                                language="json"
                                theme={theme === "dark" ? "vs-dark" : "vs"}
                                value={content}
                                onMount={onEditorMount}
                                onChange={(next) => {
                                    const nextContent = next ?? "";
                                    setContent(nextContent);
                                    contentRef.current = nextContent;
                                    setStatus("有未保存更改");
                                }}
                                options={{
                                    automaticLayout: true,
                                    readOnly: compareMode,
                                    ariaLabel: "JSON 文档内容",
                                    minimap: { enabled: false },
                                    fontSize: 13,
                                    lineNumbers: "on",
                                    tabSize: indentSize,
                                    insertSpaces: true,
                                    scrollBeyondLastLine: false,
                                    wordWrap: "off",
                                }}
                            /> : <JuLoading label={runtime ? "正在读取文档" : "正在加载编辑器"} />}
                    </div>
                </main>
            </div>
            <footer className={styles.statusBar}>
                {compareMode ? <>
                    <span>{structural ? "JSON 结构对比" : "文本对比"}</span>
                    <span role="status">{notice || (diff && diff[0] === diff[1] ? "内容一致" : structural ? "忽略对象键顺序，保留数组顺序与值类型" : "")}</span>
                </> : <>
                    <span>{status}</span>
                    <span>{diagnosis}</span>
                    <span role="status">{notice}</span>
                    <span>Ln {cursor.line}, Col {cursor.column}{selectionCount.characters > 0 && `（${selectionCount.characters} 字符${selectionCount.lineBreaks > 0 ? `，${selectionCount.lineBreaks} 换行符` : ""}）`}</span>
                    <span>{current?.document.fileName ?? "—"}</span>
                </>}
            </footer>
        </div>
    );
}
