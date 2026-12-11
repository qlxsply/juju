import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
import {
    Columns2,
    ChevronsDown,
    ChevronsUp,
    Copy,
    CopyCheck,
    Download,
    FilePlus2,
    FileText,
    FolderInput,
    Pencil,
    ListTree,
    Maximize2,
    Minimize2,
    RefreshCw,
    Search,
    Settings2,
    Trash2,
    WandSparkles,
    X,
} from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import Editor, { DiffEditor, loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/editor/contrib/folding/browser/folding.js";
import "monaco-editor/language/json/monaco.contribution.js";
import "./monaco";
import jsonIcon from "../../assets/icons/json/64x64.png";
import { useWindowDrag } from "../../hooks/useWindowDrag";
import { JuButton, JuIconButton, JuTooltip } from "../../components/ju";
import { toolCloseCoordinator } from "../../services/tool-close";
import { useThemeStore } from "../../design-system/theme-store";
import { closeCurrentToolWindow, openSettingsWindow } from "../../services/desktop";
import type { ImportedText } from "../../sdk/ui";
import type { JsonDocument, JsonDocumentSnapshot } from "./documents";
import { defaults, type JsonCommand } from "./preferences";
import {
    chooseJsonImportFiles,
    copyJsonDocumentFile,
    documents as library,
    JSON_WINDOW_HEIGHT,
    JSON_WINDOW_WIDTH,
    loadJsonSettings,
    readJsonFileDrop,
    settingsChangedEvent,
} from "./client";

loader.config({ monaco });

type Status = "已保存" | "有未保存更改" | "正在保存…" | "保存失败" | "外部修改冲突" | "已复制文件";

const editorCommands = ["New", "Save", "Format", "CopyText", "CopyMinified", "CopyFile", "FoldAll", "UnfoldAll", "UnfoldLevel", "EnterDiff"] as const;

export function JsonToolWindow() {
    const startDragging = useWindowDrag();
    const theme = useThemeStore(state => state.mode);
    const [jsonSettings, setJsonSettings] = useState(defaults);
    const { indentSize, autosaveDelayMilliseconds: autosaveDelay } = jsonSettings;
    const [documents, setDocuments] = useState<JsonDocument[]>([]);
    const [current, setCurrent] = useState<JsonDocumentSnapshot | null>(null);
    const [content, setContent] = useState("");
    const [status, setStatus] = useState<Status>("已保存");
    const [search, setSearch] = useState("");
    const [error, setError] = useState("");
    const [renameId, setRenameId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const [renameError, setRenameError] = useState("");
    const [compareMode, setCompareMode] = useState(false);
    const [compareA, setCompareA] = useState<string | null>(null);
    const [compareB, setCompareB] = useState<string | null>(null);
    const [diff, setDiff] = useState<[string, string] | null>(null);
    const [validJson, setValidJson] = useState(true);
    const [draggedId, setDraggedId] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
    const [cursor, setCursor] = useState({ line: 1, column: 1 });
    const [selectionCount, setSelectionCount] = useState({ characters: 0, lineBreaks: 0 });
    const [maximized, setMaximized] = useState(false);
    const saveTimer = useRef<number | undefined>(undefined);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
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
    const commandRef = useRef<(command: string) => void>(() => {});
    const dragCleanup = useRef<(() => void) | null>(null);
    const suppressDragClick = useRef(false);
    const shortcutMap = jsonSettings.shortcuts;
    const shortcutLabel = (command: string) => {
        const shortcut = shortcutMap[command as JsonCommand];
        return shortcut && !/^(none|f5|escape|esc)$/i.test(shortcut.trim()) ? shortcut : "";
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
        const stop = isTauri() ? listen(settingsChangedEvent, refresh) : undefined;
        return () => { active = false; void stop?.then(unlisten => unlisten()); };
    }, []);
    useEffect(() => {
        if (!isTauri()) return;
        let active = true;
        let unlisten: (() => void) | undefined;
        const currentWindow = getCurrentWindow();
        const syncMaximized = () => {
            void currentWindow.isMaximized().then((value) => {
                if (active) setMaximized(value);
            }).catch((reason: unknown) => {
                if (active) setError(`读取窗口状态失败：${String(reason)}`);
            });
        };
        void currentWindow.onResized(syncMaximized).then((stop) => {
            if (!active) { stop(); return; }
            unlisten = stop;
            syncMaximized();
        }).catch((reason: unknown) => {
            if (active) setError(`监听窗口状态失败：${String(reason)}`);
        });
        return () => { active = false; unlisten?.(); };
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
        validateJson(snapshot.content, setValidJson);
    }, []);

    useEffect(() => {
        let active = true;
        void Promise.resolve().then(() => { if (active) return refresh(); }).catch((reason: unknown) => {
            if (active) setError(`初始化 JSON 文档失败：${String(reason)}`);
        });
        return () => {
            active = false;
            if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
        };
    }, [refresh]);

    useEffect(() => {
        if (!isTauri()) return;
        let active = true;
        let unlisten: (() => void) | undefined;
        void listen("app:tool-window-reopened", () => {
            void refresh(currentRef.current?.document.id).catch((reason: unknown) => {
                if (active) setError(`刷新文档失败：${String(reason)}`);
            });
        }).then((stop) => { if (active) unlisten = stop; else stop(); });
        return () => { active = false; unlisten?.(); };
    }, [refresh]);

    const visibleDocuments = useMemo(
        () => documents.filter((item) => item.fileName.toLowerCase().includes(search.trim().toLowerCase())),
        [documents, search],
    );

    const save = useCallback(async (force = false) => {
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
                const revision = await library.save(snapshot.document.id, submitted, force ? undefined : snapshot.revision);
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

    const importFiles = useCallback(async (files: ImportedText[]) => {
        if (!files.length) return;
        try {
            if (currentRef.current && contentRef.current !== currentRef.current.content && !(await save())) return;
            const imported = await library.import(files);
            await refresh(imported.at(-1)?.id);
        } catch (reason) {
            setError(`导入失败：${String(reason)}`);
        }
    }, [refresh, save]);

    useEffect(() => {
        if (!isTauri() || compareMode) return;
        let active = true;
        const stop = listen("app:tool-files-dropped", () => {
            void readJsonFileDrop().then(files => { if (active) void importFiles(files); })
                .catch((reason: unknown) => { if (active) setError(`导入失败：${String(reason)}`); });
        });
        return () => { active = false; void stop.then(unlisten => unlisten()); };
    }, [compareMode, importFiles]);

    useEffect(() => {
        if (!current || status !== "有未保存更改") return;
        if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => void save(), Math.max(100, autosaveDelay));
        return () => {
            if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
        };
    }, [autosaveDelay, content, current, save, status]);

    useEffect(() => toolCloseCoordinator.register("json", async (reason) => {
        if (saving.current) return false;
        if (!currentRef.current || currentRef.current.content === contentRef.current) return true;
        if (await save()) return true;
        if (reason !== "window" && isTauri()) {
            const window = getCurrentWindow();
            await window.show();
            await window.unminimize();
            await window.setFocus();
        }
        const discard = window.confirm("文档尚未保存，仍要关闭 JSON 工具吗？");
        if (discard && reason === "window" && currentRef.current) {
            const saved = currentRef.current.content;
            contentRef.current = saved;
            setContent(saved);
            validateJson(saved, setValidJson);
            setStatus("已保存");
            setError("");
        }
        return discard;
    }), [save]);

    useEffect(() => {
        if (!current || status !== "已保存") return;
        let active = true;
        const timer = window.setInterval(() => {
            void library.open(current.document.id).then((snapshot) => {
                if (!active || currentRef.current?.document.id !== snapshot.document.id
                    || currentRef.current.revision === snapshot.revision || saving.current
                    || currentRef.current.content !== contentRef.current) return;
                currentRef.current = snapshot;
                contentRef.current = snapshot.content;
                setCurrent(snapshot);
                setContent(snapshot.content);
                validateJson(snapshot.content, setValidJson);
                setStatus("已保存");
                setError("");
            }).catch(() => undefined);
        }, 700);
        return () => { active = false; window.clearInterval(timer); };
    }, [current, status]);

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
        const snapshot = await library.open(document.id);
        if (request !== selectionRequest.current || saving.current || submitted !== contentRef.current) return;
        setCurrent(snapshot);
        unfoldDepth.current = 0;
        currentRef.current = snapshot;
        contentRef.current = snapshot.content;
        setContent(snapshot.content);
        setStatus("已保存");
        validateJson(snapshot.content);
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

    const format = () => {
        try {
            const formatted = JSON.stringify(JSON.parse(contentRef.current), null, indentSize);
            setContent(formatted);
            contentRef.current = formatted;
            setStatus("有未保存更改");
            setValidJson(true);
            setError("");
        } catch (reason) {
            setError(`JSON 格式错误：${String(reason)}`);
        }
    };

    const runCommand = (command: string) => {
        if (compareMode && command !== "EnterDiff" && command !== "ExitDiff") return;
        switch (command) {
            case "New": void create(); break;
            case "Save": void save(); break;
            case "Format": format(); break;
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
            case "CopyMinified": void copyMinified(); break;
            case "CopyFile": void downloadCurrent(); break;
            case "FoldAll": unfoldDepth.current = 0; void editorRef.current?.getAction("editor.foldAll")?.run(); break;
            case "UnfoldAll": void editorRef.current?.getAction("editor.unfoldAll")?.run(); break;
            case "UnfoldLevel": unfoldNextLevel(); break;
            case "EnterDiff":
                if (compareMode) void startCompare();
                else { setCompareMode(true); setDiff(null); }
                break;
            case "ExitDiff": compareRequest.current++; setDiff(null); setCompareMode(false); setCompareA(null); setCompareB(null); break;
            case "Rename": beginRename(); break;
            case "Delete": void remove(); break;
            default: break;
        }
    };

    useEffect(() => () => { dragCleanup.current?.(); }, []);

    const onEditorMount = (editor: monaco.editor.IStandaloneCodeEditor, api: typeof monaco) => {
        editorRef.current = editor;
        setEditor(editor);
        editor.onDidDispose(() => {
            if (editorRef.current === editor) editorRef.current = null;
            setEditor(previous => previous === editor ? null : previous);
        });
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

    useEffect(() => {
        if (!editor) return;
        const actions: monaco.IDisposable[] = [];
        for (const command of editorCommands) {
            const shortcut = shortcutMap[command];
            const binding = !/^(none|f5|escape|esc)$/i.test(shortcut.trim()) ? toMonacoKeybinding(shortcut, monaco) : undefined;
            if (binding === undefined) continue;
            actions.push(editor.addAction({
                id: `juju.json.${command}`,
                label: command,
                keybindings: [binding],
                run: () => commandRef.current(command),
            }));
        }
        return () => actions.forEach(action => action.dispose());
    }, [editor, shortcutMap]);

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
        for (const command of ["New", "Save", "Format", "CopyMinified", "CopyFile", "FoldAll", "UnfoldAll", "UnfoldLevel", "EnterDiff", "Rename", "Delete"]) {
            if (matchesShortcut(shortcutLabel(command), event)) {
                event.preventDefault();
                runCommand(command);
                return;
            }
        }
    };

    const copy = async (value: string) => {
        await navigator.clipboard.writeText(value);
        setError("");
    };

    const copyMinified = async () => {
        try {
            JSON.parse(contentRef.current);
            await copy(minifyJson(contentRef.current));
        } catch (reason) {
            setError(`JSON 格式错误，无法压缩复制：${String(reason)}`);
        }
    };

    const downloadCurrent = async () => {
        if (!current) return;
        if (isTauri()) {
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

    const startCompare = async () => {
        if (!compareA || !compareB || compareA === compareB) return;
        const request = ++compareRequest.current;
        try {
            if (current && status !== "已保存" && !(await save())) return;
            const [left, right] = await Promise.all([library.open(compareA), library.open(compareB)]);
            if (request !== compareRequest.current) return;
            setDiff([projectJsonForDiff(left.content), projectJsonForDiff(right.content)]);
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
        if (isTauri()) {
            // Native file drops are read through the host's drop event.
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
            if (copyFirst) await navigator.clipboard.writeText(submitted);
            const snapshot = await library.open(current.document.id);
            if (request !== selectionRequest.current || contentRef.current !== submitted || saving.current) return;
            currentRef.current = snapshot;
            contentRef.current = snapshot.content;
            setCurrent(snapshot);
            setContent(snapshot.content);
            validateJson(snapshot.content, setValidJson);
            setStatus("已保存");
            setError(copyFirst ? "当前编辑文本已复制，已重新加载磁盘版本。" : "");
        } catch (error) {
            setError(`无法重新加载文档：${String(error)}`);
        }
    };

    const importBrowserFiles = async (files: File[]) => {
        try {
            await importFiles(await Promise.all(files.map(async file => ({ name: file.name, text: await file.text() }))));
        } catch (reason) {
            setError(`导入失败：${String(reason)}`);
        }
    };

    const close = async () => {
        await closeCurrentToolWindow();
    };

    const toggleMaximized = async () => {
        if (!isTauri()) return;
        try {
            const currentWindow = getCurrentWindow();
            if (await currentWindow.isMaximized()) {
                await currentWindow.unmaximize();
                setMaximized(false);
                await currentWindow.setSize(new LogicalSize(JSON_WINDOW_WIDTH, JSON_WINDOW_HEIGHT));
                await currentWindow.center();
            } else {
                await currentWindow.maximize();
                setMaximized(true);
            }
        } catch (reason) {
            setError(`切换窗口状态失败：${String(reason)}`);
        }
    };

    useEffect(() => { commandRef.current = runCommand; });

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
            const row = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest<HTMLElement>(".json-document-row[data-document-id]");
            if (!row || !listRef.current?.contains(row) || row.dataset.documentId === sourceId) {
                target = null;
            } else {
                const rect = row.getBoundingClientRect();
                target = { id: row.dataset.documentId!, after: moveEvent.clientY >= rect.top + rect.height / 2 };
            }
            setDropTarget(target);
        };
        const cleanup = () => {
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
            validateJson(next.content, setValidJson);
        } catch (reason) {
            setError(`刷新文件列表失败：${String(reason)}`);
        }
    };

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const unmodified = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
            if (unmodified && event.key === "F5") {
                event.preventDefault();
                event.stopPropagation();
                if (!compareMode) void refreshList();
            } else if (unmodified && event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (renameId) {
                    cancelRename();
                    listRef.current?.focus();
                } else if (compareMode) {
                    runCommand("ExitDiff");
                } else {
                    void close();
                }
            } else {
                const target = event.target;
                if (compareMode) {
                    if (matchesShortcut(shortcutLabel("EnterDiff"), event)) {
                        event.preventDefault();
                        event.stopPropagation();
                        runCommand("EnterDiff");
                        return;
                    }
                    if (!(target instanceof Element) || !target.closest("input, textarea:not(.inputarea), select")) {
                        for (const command of ["New", "Save", "Format", "CopyText", "CopyMinified", "CopyFile", "FoldAll", "UnfoldAll", "UnfoldLevel", "Rename", "Delete"]) {
                            if (!matchesShortcut(shortcutLabel(command), event)) continue;
                            event.preventDefault();
                            event.stopPropagation();
                            return;
                        }
                    }
                    return;
                }
                if (!(target instanceof Element) || target.closest(".monaco-editor, .json-document-list, input, textarea, select")) return;
                for (const command of ["New", "Save", "Format", "CopyMinified", "CopyFile", "FoldAll", "UnfoldAll", "UnfoldLevel", "EnterDiff", "Rename", "Delete"]) {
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
        if (!isTauri()) {
            document.getElementById("json-import-input")?.click();
            return;
        }
        try {
            await importFiles(await chooseJsonImportFiles());
        } catch (reason) {
            setError(`导入失败：${String(reason)}`);
        }
    };

    const activeRenameSession = renameSession.current;
    return (
        <div className="json-tool-window" onDragOver={(event) => { event.preventDefault(); if (compareMode) event.dataTransfer.dropEffect = "none"; }} onDrop={(event) => void handleDrop(event)}>
            <header className="json-toolbar draggable-titlebar" onMouseDown={startDragging}>
                <div className="json-brand"><img src={jsonIcon} width={19} height={19} alt="" /> <strong>JSON 格式化</strong></div>
                <div className="json-toolbar-actions">
                    <input id="json-import-input" type="file" accept=".json,application/json" multiple hidden onChange={(event) => {
                        const selected = Array.from(event.currentTarget.files ?? []);
                        if (!selected.length) return;
                        event.currentTarget.value = "";
                        void importBrowserFiles(selected);
                        event.currentTarget.value = "";
                    }} />
                    {compareMode ? <>
                        <JuButton disabled={!compareA || !compareB} onClick={() => void startCompare()}>开始对比</JuButton>
                        <JuButton variant="outline" disabled={!compareA || !compareB} onClick={() => { compareRequest.current++; setCompareA(compareB); setCompareB(compareA); setDiff((previous) => previous ? [previous[1], previous[0]] : null); }}>交换 AB</JuButton>
                        <JuButton variant="outline" disabled={!compareA && !compareB} onClick={() => { compareRequest.current++; setCompareA(null); setCompareB(null); setDiff(null); }}>重新选择</JuButton>
                        <JuButton variant="outline" onClick={() => runCommand("ExitDiff")}>退出对比</JuButton>
                    </> : <>
                    {tooltip(<JuButton variant="outline" onClick={format}><WandSparkles size={15} /> 格式化</JuButton>, "格式化", "Format", "bottom")}
                    {tooltip(<JuButton variant="outline" disabled={!!diff} onClick={() => runCommand("FoldAll")}><ChevronsUp size={15} /> 折叠</JuButton>, "折叠", "FoldAll", "bottom")}
                    {tooltip(<JuButton variant="outline" disabled={!!diff} onClick={() => runCommand("UnfoldAll")}><ChevronsDown size={15} /> 展开</JuButton>, "展开", "UnfoldAll", "bottom")}
                    {tooltip(<JuButton variant="outline" disabled={!!diff} onClick={() => runCommand("UnfoldLevel")}><ListTree size={15} /> 逐层展开</JuButton>, "逐层展开", "UnfoldLevel", "bottom")}
                    {tooltip(<JuButton variant="outline" onClick={() => void copy(content)}><Copy size={15} /> 复制</JuButton>, "复制", "CopyText", "bottom")}
                    {tooltip(<JuButton variant="outline" onClick={() => void copyMinified()}><CopyCheck size={15} /> 压缩复制</JuButton>, "压缩复制", "CopyMinified", "bottom")}
                    {tooltip(<JuButton variant="outline" onClick={() => void downloadCurrent()}><Download size={15} /> 复制文件</JuButton>, "复制文件", "CopyFile", "bottom")}
                    {tooltip(<JuButton variant="outline" onClick={() => { setCompareMode(true); setDiff(null); }}><Columns2 size={15} /> 文本对比</JuButton>, "文本对比", "EnterDiff", "bottom")}
                    <JuButton variant="outline" onClick={() => void openSettingsWindow("json")}><Settings2 size={15} /> 设置</JuButton>
                    <JuTooltip content="F5" side="bottom"><JuButton variant="outline" onClick={() => void refreshList()}><RefreshCw size={15} /> 刷新</JuButton></JuTooltip>
                    </>}
                    <JuTooltip content={maximized ? "恢复窗口" : "最大化"} side="bottom">
                        <JuIconButton label={maximized ? "恢复窗口" : "最大化"} disabled={!isTauri()} onClick={() => void toggleMaximized()}>
                            {maximized ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
                        </JuIconButton>
                    </JuTooltip>
                    <JuTooltip content="关闭" side="bottom">
                        <JuIconButton label="关闭 JSON 工具" onMouseDown={(event) => event.stopPropagation()} onClick={() => void close()}><X size={17} /></JuIconButton>
                    </JuTooltip>
                </div>
            </header>
            {isTauri() && !maximized && (["North", "South", "East", "West", "NorthEast", "NorthWest", "SouthEast", "SouthWest"] as const).map((direction) =>
                <div key={direction} aria-hidden="true" className={`json-resize-handle json-resize-${direction.toLowerCase()}`}
                    onMouseDown={(event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        void getCurrentWindow().startResizeDragging(direction).catch((reason: unknown) => setError(`调整窗口大小失败：${String(reason)}`));
                    }} />
            )}
            <div className="json-tool-body">
                <aside className="json-document-sidebar">
                    <div className="json-file-heading"><div className="json-file-heading-title"><strong>文件列表</strong>{compareMode && <span className="json-compare-mode-label">对比模式</span>}</div><span>{documents.length} 个</span></div>
                    <label className="json-filter"><Search size={15} /><input aria-label="搜索文件" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder="搜索文件" /></label>
                    <div ref={listRef} className="json-document-list" tabIndex={-1} onKeyDown={onDocumentListKeyDown} onClickCapture={(event) => { if (suppressDragClick.current) { event.preventDefault(); event.stopPropagation(); suppressDragClick.current = false; } }}>
                        {visibleDocuments.map((document) => {
                            const slot = compareMode ? document.id === compareA ? "A" : document.id === compareB ? "B" : null : null;
                            const unavailable = compareMode && !!compareA && !!compareB && !slot;
                            return <div key={document.id} data-document-id={document.id} className={`json-document-row${!compareMode && current?.document.id === document.id ? " selected" : ""}${slot ? " compare-selected" : ""}${unavailable ? " compare-unavailable" : ""}${dropTarget?.id === document.id ? dropTarget.after ? " drop-after" : " drop-before" : ""}${draggedId === document.id ? " dragging" : ""}`}
                                onMouseDown={(event) => startDocumentDrag(event, document.id)} onDragStart={(event) => event.preventDefault()}>
                                {renameId === document.id ? (
                                    <div className="json-rename"><input aria-label="重命名文档" aria-invalid={!!renameError} autoFocus value={renameValue} onChange={(event) => { setRenameValue(event.currentTarget.value); setRenameError(""); }} onBlur={() => { if (renameSession.current === activeRenameSession && !renameError) void finishRename(); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void finishRename(); } if (event.key === "Escape") { event.preventDefault(); cancelRename(); listRef.current?.focus(); } }} />{renameError && <span role="alert">{renameError}</span>}</div>
                                ) : (
                                    <button className="json-document-select" tabIndex={-1} aria-disabled={unavailable || undefined} onMouseDown={() => { if (renameId && renameId !== document.id) cancelRename(); }} onClick={() => { if (unavailable) return; listRef.current?.focus(); void selectDocument(document); }} onDoubleClick={() => { if (!compareMode) beginRename(document); }}>
                                        <FileText size={16} /><span>{document.fileName.replace(/\.json$/i, "")}</span>{slot && <span className="json-compare-badge">{slot}</span>}
                                    </button>
                                )}
                            </div>
                        })}
                    </div>
                    <div className="json-sidebar-actions">
                        {tooltip(<JuIconButton label="新建文档" disabled={compareMode} onClick={() => void create()}><FilePlus2 size={15} /></JuIconButton>, "新建文档", "New")}
                        {tooltip(<JuIconButton label="导入文件" disabled={compareMode} onClick={() => void importNativeFiles()}><FolderInput size={15} /></JuIconButton>, "导入文件")}
                        {tooltip(<JuIconButton label="重命名文档" disabled={compareMode || !current} onClick={() => beginRename()}><Pencil size={15} /></JuIconButton>, "重命名文档", "Rename")}
                        {tooltip(<JuIconButton label="删除文档" disabled={compareMode || !current} onClick={() => void remove()}><Trash2 size={15} /></JuIconButton>, "删除文档", "Delete")}
                    </div>
                </aside>
                    <main className="json-editor-area">
                    {error && (
                        <div role="alert" className="json-error">
                            <span>{error}</span>
                            {status === "外部修改冲突" && current && (
                                <span className="json-conflict-actions">
                                    <JuButton size="compact" variant="outline" onClick={() => void reloadFromDisk(false)}>重新加载磁盘</JuButton>
                                    <JuButton size="compact" onClick={() => void save(true)}>确认覆盖</JuButton>
                                    <JuButton size="compact" variant="ghost" onClick={() => void reloadFromDisk(true)}>复制当前文本并重载</JuButton>
                                </span>
                            )}
                        </div>
                    )}
                    {compareMode && (diff ? (
                        <div className="json-diff-view">
                            <DiffEditor
                                height="100%"
                                original={diff[0]}
                                modified={diff[1]}
                                language="json"
                                theme={theme === "dark" ? "vs-dark" : "vs"}
                                options={{ readOnly: true, automaticLayout: true, renderSideBySide: true, minimap: { enabled: false } }}
                            />
                        </div>
                    ) : (
                        <div className="json-compare-empty" role="status">
                            <Columns2 size={28} aria-hidden="true" />
                            <p>{compareA && compareB ? "已选择两个文档，点击「开始对比」" : compareA || compareB ? "请再选择一个文档" : "请在左侧选择两个文档进行对比"}</p>
                        </div>
                    ))}
                    <div className="json-editor-session" hidden={compareMode}>
                            <div className="json-editor-heading"><strong>{current?.document.fileName ?? "正在加载…"}</strong><span>{validJson ? "JSON 有效" : "JSON 格式无效"}</span></div>
                            <Editor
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
                                    validateJson(nextContent, setValidJson);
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
                            />
                    </div>
                </main>
            </div>
            <footer className="json-status-bar">
                {compareMode ? <span>对比模式</span> : <>
                    <span>{status}</span>
                    <span>JSON {validJson ? "有效" : "无效"}</span>
                    <span>Ln {cursor.line}, Col {cursor.column}{selectionCount.characters > 0 && `（${selectionCount.characters} 字符${selectionCount.lineBreaks > 0 ? `，${selectionCount.lineBreaks} 换行符` : ""}）`}</span>
                    <span>{current?.document.fileName ?? "—"}</span>
                </>}
            </footer>
        </div>
    );
}

function validateJson(content: string, setValid: (value: boolean) => void = () => undefined) {
    try {
        JSON.parse(content);
        setValid(true);
    } catch {
        setValid(false);
    }
}

function minifyJson(source: string): string {
    let output = "";
    let inString = false;
    let escaped = false;
    for (const character of source) {
        if (inString) {
            output += character;
            if (escaped) escaped = false;
            else if (character === "\\") escaped = true;
            else if (character === '"') inString = false;
        } else if (character === '"') {
            inString = true;
            output += character;
        } else if (!/\s/.test(character)) output += character;
    }
    return output;
}

function projectJsonForDiff(source: string): string {
    try {
        return JSON.stringify(JSON.parse(source), null, 2);
    } catch {
        return source;
    }
}

function toMonacoKeybinding(shortcut: string, api: typeof monaco): number | undefined {
    const keyNames: Record<string, string> = {
        escape: "Escape",
        delete: "Delete",
        backspace: "Backspace",
        enter: "Enter",
        space: "Space",
        tab: "Tab",
        up: "UpArrow",
        down: "DownArrow",
        left: "LeftArrow",
        right: "RightArrow",
        home: "Home",
        end: "End",
        pageup: "PageUp",
        pagedown: "PageDown",
        insert: "Insert",
    };
    const normalized = shortcut.trim().replace(/\s*\+\s*/g, "+");
    const strokes = normalized.split(/\s+/).filter(Boolean).map((stroke) => {
        const parts = stroke.split("+").map((part) => part.trim());
        const key = parts.pop()?.toLowerCase() ?? "";
        const keyName = keyNames[key] ?? (key.length === 1 && /[a-z]/.test(key) ? `Key${key.toUpperCase()}` : key.length === 1 && /\d/.test(key) ? `Digit${key}` : key);
        const keyCode = (api.KeyCode as unknown as Record<string, number>)[keyName];
        if (keyCode === undefined) return undefined;
        let modifiers = 0;
        if (parts.some((part) => part.toLowerCase() === "ctrl" || part.toLowerCase() === "control")) modifiers |= api.KeyMod.CtrlCmd;
        if (parts.some((part) => part.toLowerCase() === "alt")) modifiers |= api.KeyMod.Alt;
        if (parts.some((part) => part.toLowerCase() === "shift")) modifiers |= api.KeyMod.Shift;
        return modifiers | keyCode;
    });
    if (!strokes.length || strokes.some((stroke) => stroke === undefined) || strokes.length > 2) return undefined;
    return strokes.length === 1 ? strokes[0] : api.KeyMod.chord(strokes[0]!, strokes[1]!);
}

function matchesShortcut(
    shortcut: string,
    event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): boolean {
    if (!shortcut) return false;
    const parts = shortcut.replace(/\s*\+\s*/g, "+").split("+").map((part) => part.trim().toLowerCase());
    const key = parts.at(-1);
    if (!key || event.key.toLowerCase() !== key.toLowerCase()) return false;
    return parts.includes("ctrl") === (event.ctrlKey || event.metaKey)
        && parts.includes("alt") === event.altKey
        && parts.includes("shift") === event.shiftKey;
}
