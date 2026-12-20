import mysql from "./mysql.module.css";
import { isDesktop } from "../../sdk/windows/host";
import { useCallback, useEffect, useState } from "react";
import { JuButton, JuEmptyState, JuSelect } from "../../components/ju";
import { WindowActions } from "../../components/shell/WindowFrame";
import type { MysqlCertificates, MysqlProfile } from "./profiles";
import { commitMysqlConnections, connectionFile } from "./storage";
import { ToolServiceError } from "../../sdk/errors";
import { toolClient } from "../../sdk/ui";
import { BackupPane } from "./BackupPane";
import { ComparePane } from "./ComparePane";
import { ConnectionsPane } from "./ConnectionsPane";
import { loadCatalog, type BackupCatalog } from "./backups";
import { formatConnections, parseConnections } from "./connections";
import { MysqlNotice } from "./MysqlNotice";
import { useMysqlWork } from "./work";
import manifest from "./manifest.json";

const files = toolClient(manifest.id);
const pages = [
    { value: "connections", label: "连接管理" }, { value: "backup", label: "结构备份" }, { value: "compare", label: "结构对比" },
];

export default function MysqlWindow() {
    const [active, setActive] = useState("connections");
    const [profiles, setProfiles] = useState<MysqlProfile[]>([]);
    const [csvRevision, setCsvRevision] = useState<string | null>();
    const [connectionError, setConnectionError] = useState("");
    const [catalog, setCatalog] = useState<BackupCatalog>();
    const [catalogError, setCatalogError] = useState("");
    const work = useMysqlWork();
    const { run } = work;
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
        if (!isDesktop()) return;
        void run("读取连接与备份目录", async ({ signal }) => {
            await Promise.all([readConnections(signal), refresh(signal)]);
        });
    }, [readConnections, refresh, run]);
    const saveConnections = async (next: MysqlProfile[], id: string, certificates: MysqlCertificates, signal: AbortSignal) => {
        if (csvRevision === undefined) throw new Error("请先重新读取连接文档。");
        try {
            const mode = next.find(profile => profile.config.id === id)?.config.transport ?? "disabled";
            const revision = await commitMysqlConnections(formatConnections(next), csvRevision, id, mode, certificates, signal);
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
    return <div className={mysql.shell}>
        <WindowActions>
            <JuSelect ariaLabel="切换功能" value={active} options={pages} disabled={work.busy} onValueChange={value => {
                work.setError("");
                setActive(value);
            }} />
        </WindowActions>
        {!isDesktop() ? <JuEmptyState title={`请在 JuJu 桌面应用中使用 ${manifest.title}`} /> : <>
            <main className={active === "connections" ? mysql.connectionsMain : undefined}>
                {active === "connections" && <>
                    {connectionError && <div className={mysql.actions}><MysqlNotice text={connectionError} level="error" />
                        <JuButton size="compact" variant="ghost" disabled={work.busy}
                            onClick={() => void run("重新读取连接文档", ({ signal }) => readConnections(signal))}>重新读取连接文档</JuButton>
                    </div>}
                    {!connectionError && work.error && <MysqlNotice text={work.error} level="error" />}
                    <ConnectionsPane profiles={profiles} onChange={saveConnections} canSave={csvRevision !== undefined} work={work} />
                </>}
                {active === "backup" && <>
                    {catalog
                        ? <BackupPane key={catalog.root} catalog={catalog} profiles={profiles} refresh={refresh} work={work} />
                        : <JuEmptyState title={catalogError ? "无法读取备份目录" : "还没有可用的备份目录"}
                            action={catalogError ? <>
                                <MysqlNotice text={catalogError} level="error" />
                                <JuButton variant="outline" disabled={work.busy}
                                    onClick={() => void run("读取备份目录", ({ signal }) => refresh(signal))}>重试</JuButton>
                            </> : undefined} />}
                </>}
                {active === "compare" && <ComparePane catalog={catalog} catalogError={catalogError} profiles={profiles} work={work} />}
            </main>
        </>}
    </div>;
}
