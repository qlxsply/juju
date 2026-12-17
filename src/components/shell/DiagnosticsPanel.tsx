import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { AppSettings } from "../../services/desktop";
import { environment } from "../../services/environment";
import { builtins } from "../../tools/builtins";
import { JuButton, JuCheckbox, JuInput, JuSelect } from "../ju";
import { SettingRow } from "./settings-controls";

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

export function DiagnosticsPanel({ settings, commit }: {
    settings: AppSettings; commit: (settings: AppSettings) => Promise<boolean>;
}) {
    const [status, setStatus] = useState<Status>();
    const [rows, setRows] = useState<Row[]>();
    const [search, setSearch] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const selected = settings.logModules ?? [];
    const level = settings.logLevel && settings.logLevel !== "auto" ? settings.logLevel :
        environment.development || settings.debugLogging ? "debug" : "info";
    useEffect(() => {
        if (isTauri()) void manage<Status>("status").then(setStatus).catch(e => setMessage(String(e)));
    }, []);
    const run = async (action: "recent" | "clear" | "export") => {
        if (action === "clear" && !window.confirm("清理全部应用日志（包括旧版日志）？此操作不可撤销。")) return;
        setBusy(true);
        setMessage("");
        try {
            if (action === "recent") setRows((await manage<Row[]>(action)).reverse());
            else if (await manage<boolean>(action)) {
                setMessage(action === "clear" ? "已清理日志" : "已导出诊断日志");
                if (action === "clear") setRows(undefined);
            }
            setStatus(await manage<Status>("status"));
        } catch (error) { setMessage(String(error)); }
        finally { setBusy(false); }
    };
    return <>
        <SettingRow kind="select" label="日志级别">
            <JuSelect ariaLabel="日志级别" value={level} options={[
                { value: "info", label: "标准日志" }, { value: "debug", label: "调试日志" },
                { value: "trace", label: "深度调试日志" },
            ]} onValueChange={value => void commit({ ...settings, logLevel: value as AppSettings["logLevel"] })} />
        </SettingRow>
        {level !== "info" && <details>
            <summary>调试范围 · {selected.length ? `已选 ${selected.length} 项` : "全部模块"}</summary>
            <p>留空时记录全部模块。警告和错误始终记录。</p>
            <div className="diagnostic-options">{modules.map(([id, label]) =>
                <JuCheckbox key={id} checked={selected.includes(id)} label={label}
                    onCheckedChange={checked => void commit({ ...settings, logModules: checked
                        ? [...selected, id] : selected.filter(item => item !== id) })} />)}</div>
        </details>}
        {status && <>
            <p>当前会话 {status.sessionId} · 日志占用 {(status.bytes / 1048576).toFixed(2)} MB</p>
            <div className="diagnostic-actions">
                <JuButton size="compact" disabled={busy} onClick={() => void run("recent")}>{rows ? "刷新记录" : "最近记录"}</JuButton>
                <JuButton size="compact" disabled={busy} onClick={() => void run("export")}>导出诊断日志</JuButton>
                <JuButton size="compact" disabled={busy} onClick={() => void run("clear")}>清理日志</JuButton>
            </div>
        </>}
        {message && <p role="status">{message}</p>}
        {rows && <>
            <JuInput label="搜索最近 200 条记录" value={search} placeholder="追踪编号、操作、错误码" onChange={e => setSearch(e.target.value)} />
            <div className="diagnostic-events">
                {rows.filter(row => JSON.stringify(row).toLowerCase().includes(search.trim().toLowerCase())).map((row, i) =>
                    <details key={`${row.traceId}:${row.spanId}:${i}`}>
                        <summary>{row.time.slice(11, 23)} {row.level} [{row.tool}] {row.traceId} {row.operation} · {row.event} {row.message}</summary>
                        <JuButton size="compact" onClick={() => setSearch(row.traceId)}>只看本次操作</JuButton>
                        <pre>{JSON.stringify(row, null, 2)}</pre>
                    </details>)}
                {!rows.length && <p>暂无记录</p>}
            </div>
        </>}
    </>;
}
