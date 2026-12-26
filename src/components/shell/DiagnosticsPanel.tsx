import updates from "./updates.module.css";
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ChevronDown, Download, History, RefreshCw, Trash2 } from "lucide-react";
import { openLogDirectory, type AppSettings } from "../../services/desktop";
import { environment } from "../../services/environment";
import { builtins } from "../../tools/builtins";
import { JuButton, JuCheckbox, JuConfirmDialog, JuInput, JuSelect, JuToast } from "../ju";
import { PathRow, SettingRow, ToolSwitch } from "./settings-controls";

const modules = [
    ["core", "应用核心"], ["launcher", "启动器"], ["settings", "设置"], ["windows", "窗口管理"],
    ["files", "文件服务"], ["background", "工具后台"], ["frontend", "前端"],
    ...builtins.map(tool => [tool.id, tool.title]),
];
interface Status { bytes: number; sessionId: string }
interface Row {
    time: string; traceId: string; spanId: string; level: string; operation: string;
    event: string; tool: string; message: string; source: string; durationMs?: number;
}
const manage = <T,>(action: string) => invoke<T>("diagnostics", { action });

export function DiagnosticsPanel({ settings, commit, logDirectory }: {
    settings: AppSettings; commit: (settings: AppSettings) => Promise<boolean>; logDirectory: string;
}) {
    const [status, setStatus] = useState<Status>();
    const [rows, setRows] = useState<Row[]>();
    const [search, setSearch] = useState("");
    const [message, setMessage] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    const [confirmDeveloperMode, setConfirmDeveloperMode] = useState(false);
    const [savingDeveloperMode, setSavingDeveloperMode] = useState(false);
    const setDeveloperMode = async (enabled: boolean) => {
        if (savingDeveloperMode) return;
        setSavingDeveloperMode(true);
        try {
            const saved = await commit({
                ...settings,
                developerMode: enabled,
                developerModeAcknowledged: settings.developerModeAcknowledged || (enabled && !environment.development),
            });
            if (saved) setNotice(enabled ? "已开启开发模式" : "已禁用开发者快捷键。请关闭已打开的开发者工具或重启应用。");
        } finally {
            setSavingDeveloperMode(false);
        }
    };
    const selected = settings.logModules ?? [];
    const level = settings.logLevel && settings.logLevel !== "auto" ? settings.logLevel :
        environment.development || settings.debugLogging ? "debug" : "info";
    useEffect(() => {
        if (isTauri()) void manage<Status>("status").then(setStatus).catch(e => setMessage(String(e)));
    }, []);
    useEffect(() => {
        if (!notice) return;
        const timer = window.setTimeout(() => setNotice(""), 2400);
        return () => window.clearTimeout(timer);
    }, [notice]);
    const run = async (action: "recent" | "clear" | "export") => {
        setBusy(true);
        setMessage("");
        setNotice("");
        try {
            if (action === "recent") setRows((await manage<Row[]>(action)).reverse());
            else if (await manage<boolean>(action)) {
                setNotice(action === "clear" ? "已清理日志" : "已导出诊断日志");
                if (action === "clear") {
                    setRows(previous => previous && []);
                    setSearch("");
                }
            }
            setStatus(await manage<Status>("status"));
        } catch (error) { setMessage(String(error)); }
        finally { setBusy(false); }
    };
    const query = search.trim().toLowerCase();
    const visibleRows = query ? rows?.filter(row => JSON.stringify(row).toLowerCase().includes(query)) : rows;
    return <>
        <SettingRow kind="toggle" label="开发模式" info="开启后按 F12 打开开发者工具。关闭开发模式后，请手动关闭已打开的开发者工具或重启应用。">
            <ToolSwitch label="开发模式" checked={settings.developerMode} onChange={enabled => {
                if (enabled && !environment.development && !settings.developerModeAcknowledged) {
                    setConfirmDeveloperMode(true);
                } else void setDeveloperMode(enabled);
            }} />
        </SettingRow>
        <JuConfirmDialog title="开启开发模式？" open={confirmDeveloperMode} onOpenChange={setConfirmDeveloperMode}
            description="开发者工具可以查看和修改应用运行状态，可能暴露敏感数据。请仅在开发或排查问题时开启。"
            confirmLabel="开启" onConfirm={() => void setDeveloperMode(true)} />
        <SettingRow kind="select" label="日志级别">
            <JuSelect ariaLabel="日志级别" value={level} options={[
                { value: "info", label: "标准日志" }, { value: "debug", label: "调试日志" },
                { value: "trace", label: "深度调试日志" },
            ]} onValueChange={value => void commit({ ...settings, logLevel: value as AppSettings["logLevel"] })} />
        </SettingRow>
        {level !== "info" && <details className={updates.diagnosticScope}>
            <summary>
                <span>调试范围</span>
                <span>{selected.length ? `已选 ${selected.length} 项` : "全部模块"}</span>
                <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <p>未选择时记录全部模块，警告和错误始终记录。</p>
            <div className={updates.diagnosticOptions}>{modules.map(([id, label]) =>
                <JuCheckbox key={id} checked={selected.includes(id)} label={label}
                    onCheckedChange={checked => void commit({ ...settings, logModules: checked
                        ? [...selected, id] : selected.filter(item => item !== id) })} />)}</div>
        </details>}
        <PathRow path={logDirectory} label="应用日志" onOpen={openLogDirectory} />
        {status && <div className={updates.diagnosticToolbar}>
            <dl>
                <div><dt>当前会话</dt><dd>{status.sessionId}</dd></div>
                <div><dt>日志占用</dt><dd>{(status.bytes / 1048576).toFixed(2)} MB</dd></div>
            </dl>
            <div className={updates.diagnosticActions}>
                <JuButton size="compact" variant="outline" disabled={busy} onClick={() => void run("recent")}>
                    {rows ? <RefreshCw size={14} /> : <History size={14} />}{rows ? "刷新记录" : "最近记录"}
                </JuButton>
                <JuButton size="compact" variant="outline" disabled={busy} onClick={() => void run("export")}>
                    <Download size={14} />导出诊断日志
                </JuButton>
                <JuConfirmDialog title="清理日志" description="清理全部应用日志（包括旧版日志）？此操作不可撤销。"
                    destructive confirmLabel="确认清理" onConfirm={() => void run("clear")}
                    trigger={<JuButton size="compact" variant="ghost" disabled={busy}>
                        <Trash2 size={14} />清理日志
                    </JuButton>} />
            </div>
        </div>}
        {notice && <JuToast>{notice}</JuToast>}
        {message && <p className={updates.diagnosticMessage} role="alert">{message}</p>}
        {visibleRows && <div className={updates.diagnosticHistory}>
            <JuInput label="搜索最近 200 条记录" value={search} placeholder="追踪编号、操作、错误码" onChange={e => setSearch(e.target.value)} />
            <div className={updates.diagnosticEvents}>
                {visibleRows.map((row, i) =>
                    <details key={`${row.traceId}:${row.spanId}:${i}`}>
                        <summary>{row.time.slice(11, 23)} {row.level} [{row.tool}] {row.traceId} {row.operation} · {row.event} {row.message}</summary>
                        <JuButton size="compact" onClick={() => setSearch(row.traceId)}>只看本次操作</JuButton>
                        <pre>{JSON.stringify(row, null, 2)}</pre>
                    </details>)}
                {!visibleRows.length && <p>{rows?.length ? "没有匹配的记录" : "暂无记录"}</p>}
            </div>
        </div>}
    </>;
}
