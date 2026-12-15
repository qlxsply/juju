import { useCallback, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minus, Minimize2, X } from "lucide-react";
import { JuButton, JuEmptyState, JuIconButton, JuScrollArea, JuSelect, JuStatusBar } from "../../components/ju";
import { useWindowDrag } from "../../hooks/useWindowDrag";
import { commitMysqlConnections, type MysqlCertificates, type MysqlProfile } from "../../sdk/mysql";
import { ToolServiceError } from "../../sdk/errors";
import { toolClient } from "../../sdk/ui";
import { closeCurrentToolWindow } from "../../services/desktop";
import { BackupPane } from "./BackupPane";
import { ComparePane } from "./ComparePane";
import { ConnectionsPane } from "./ConnectionsPane";
import { loadCatalog, type BackupCatalog } from "./backups";
import { formatConnections, parseConnections } from "./connections";
import { SchemaNotice } from "./SchemaNotice";
import { useSchemaWork } from "./work";
import manifest from "./manifest.json";
import icon from "./icon.svg";
import "./mysqlschema.css";

const files = toolClient(manifest.id);
const connectionFile = "connections.csv";
const pages = [
    { value: "connections", label: "连接管理" }, { value: "backup", label: "结构备份" }, { value: "compare", label: "结构对比" },
];
const edges = ["North", "South", "East", "West", "NorthEast", "NorthWest", "SouthEast", "SouthWest"] as const;

export default function MysqlSchemaWindow() {
    const [active, setActive] = useState("connections");
    const [profiles, setProfiles] = useState<MysqlProfile[]>([]);
    const [csvRevision, setCsvRevision] = useState<string | null>();
    const [connectionError, setConnectionError] = useState("");
    const [catalog, setCatalog] = useState<BackupCatalog>();
    const [catalogError, setCatalogError] = useState("");
    const [maximized, setMaximized] = useState(false);
    const work = useSchemaWork();
    const { run, setError } = work;
    const drag = useWindowDrag();
    const readConnections = useCallback(async (signal: AbortSignal) => {
        try {
            const { text, revision } = await files.readDocument(connectionFile);
            const profiles = text === null ? [] : parseConnections(text);
            signal.throwIfAborted();
            setProfiles(profiles);
            setCsvRevision(revision);
            setConnectionError("");
        } catch (error) {
            if (signal.aborted) return;
            setConnectionError(String(error));
            setCsvRevision(undefined);
        }
    }, []);
    const refresh = useCallback(async (signal?: AbortSignal) => {
        try {
            const catalog = await loadCatalog();
            signal?.throwIfAborted();
            setCatalog(catalog);
            setCatalogError("");
        } catch (error) {
            if (signal?.aborted) return;
            setCatalog(undefined);
            setCatalogError(String(error));
        }
    }, []);
    useEffect(() => {
        if (!isTauri()) return;
        void run("读取连接与备份目录", async ({ signal }) => {
            await Promise.all([readConnections(signal), refresh(signal)]);
        });
        const current = getCurrentWindow();
        const updateSize = () => { void current.isMaximized().then(setMaximized).catch(() => undefined); };
        updateSize();
        const cleanup = current.onResized(updateSize);
        return () => { void cleanup.then(remove => remove()).catch(() => undefined); };
    }, [readConnections, refresh, run]);
    const saveConnections = async (next: MysqlProfile[], id: string, certificates: MysqlCertificates) => {
        if (csvRevision === undefined) throw new Error("请先重新读取连接文档。");
        try {
            const mode = next.find(profile => profile.config.id === id)?.config.transport ?? "disabled";
            const revision = await commitMysqlConnections(formatConnections(next), csvRevision, id, mode, certificates);
            setCsvRevision(revision);
            setProfiles(next);
        } catch (error) {
            if (error instanceof ToolServiceError && error.details.code === "conflict") {
                setConnectionError(error.message);
                setCsvRevision(undefined);
            }
            throw error;
        }
    };
    const windowAction = (action: () => Promise<unknown>) => { void action().catch(error => setError(String(error))); };
    const toggleMaximized = async () => {
        const current = getCurrentWindow();
        if (await current.isMaximized()) await current.unmaximize();
        else await current.maximize();
    };
    return <div className="mysql-shell">
        <header className="mysql-heading" onMouseDown={drag}>
            <img src={icon} alt="" /><h1>{manifest.title}</h1>
            <JuSelect ariaLabel="切换功能" value={active} options={pages} disabled={work.busy} onValueChange={value => {
                work.setError("");
                setActive(value);
            }} />
            <div className="mysql-window-controls">
                <JuIconButton label="最小化" disabled={!isTauri()} onClick={() => windowAction(() => getCurrentWindow().minimize())}><Minus size={16} /></JuIconButton>
                <JuIconButton label={maximized ? "还原" : "最大化"} disabled={!isTauri()} onClick={() => windowAction(toggleMaximized)}>
                    {maximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                </JuIconButton>
                <JuIconButton label="关闭 MySQL Schema" disabled={!isTauri()} onClick={() => windowAction(closeCurrentToolWindow)}><X size={17} /></JuIconButton>
            </div>
        </header>
        {isTauri() && !maximized && edges.map(edge => <div key={edge} aria-hidden="true" className={`mysql-resize mysql-resize-${edge.toLowerCase()}`}
            onMouseDown={event => {
                if (event.button !== 0) return;
                event.preventDefault();
                windowAction(() => getCurrentWindow().startResizeDragging(edge));
            }} />)}
        {!isTauri() ? <JuEmptyState title="请在 JuJu 桌面应用中使用 MySQL Schema" /> : <>
            <main className={active === "connections" ? "mysql-connections-main" : undefined}>
                {active === "connections" && <>
                    {connectionError && <div className="mysql-actions"><SchemaNotice text={connectionError} level="error" />
                        <JuButton size="compact" variant="ghost" disabled={work.busy}
                            onClick={() => void run("重新读取连接文档", ({ signal }) => readConnections(signal))}>重新读取连接文档</JuButton>
                    </div>}
                    {!connectionError && work.error && <SchemaNotice text={work.error} level="error" />}
                    <ConnectionsPane profiles={profiles} onChange={saveConnections} canSave={csvRevision !== undefined} work={work} />
                </>}
                {active === "backup" && <>
                    {catalog
                        ? <BackupPane key={catalog.root} catalog={catalog} profiles={profiles} refresh={refresh} work={work} />
                        : <JuEmptyState title={catalogError ? "无法读取备份目录" : "还没有可用的备份目录"}
                            action={catalogError ? <>
                                <SchemaNotice text={catalogError} level="error" />
                                <JuButton variant="outline" disabled={work.busy}
                                    onClick={() => void run("读取备份目录", ({ signal }) => refresh(signal))}>重试</JuButton>
                            </> : undefined} />}
                </>}
                {active === "compare" && <JuScrollArea className="mysql-page-scroll">
                    <ComparePane catalog={catalog} catalogError={catalogError} profiles={profiles} work={work} />
                </JuScrollArea>}
            </main>
            {active === "compare" && (work.busy || work.error) && <JuStatusBar>
                <span aria-live="polite">{work.error ? "操作失败" : work.status}</span>
                {work.error && <SchemaNotice text={work.error} level="error" />}
                {work.busy && !work.committing && <JuButton size="compact" variant="ghost" onClick={work.cancel}>取消任务</JuButton>}
            </JuStatusBar>}
        </>}
    </div>;
}
