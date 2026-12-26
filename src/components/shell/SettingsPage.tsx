import { clsx } from "clsx";
import styles from "./settings.module.css";
import updates from "./updates.module.css";
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import {
    BriefcaseBusiness,
    ChevronDown,
    CalendarDays,
    CodeXml,
    Download,
    FileText,
    Keyboard,
    List,
    Monitor,
    RefreshCw,
    Settings as SettingsIcon,
    Puzzle,
    type LucideIcon,
} from "lucide-react";
import {
    JuButton,
    JuBadge,
    JuDialog,
    JuSelect,
    JuScrollArea,
} from "../ju";
import type { AppSettings, CommitSettings } from "../../services/desktop";
import { windowReadiness } from "../../sdk/windows/window-readiness";
import { environment, jujuIcon } from "../../services/environment";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import {
    setPendingDataRoot,
    restartForDataRoot,
    checkForUpdates,
    installUpdate,
    getLogDirectory,
    getAppVersion,
    getUpdateStatus,
    saveAppSettings,
    setToolEnabled,
    loadSettingsPageSettings,
    toolDataDirectory,
    type UpdateStatus,
} from "../../services/desktop";
import { builtins } from "../../tools/builtins";
import { useThemeStore } from "../../design-system/theme-store";
import { WindowFrame } from "./WindowFrame";
import { HolidaySettingsPage } from "./HolidaySettingsPage";
import { ToolOrderSettings } from "./ToolOrderSettings";
import { PathRow, SettingRow, SettingsSection, ShortcutRow, ToolSwitch, ValidatedNumberSetting } from "./settings-controls";
import { canonicalShortcut } from "./shortcut-utils";
import { invoke } from "../../services/tauri/invoke";

type PageId =
    | "general"
    | "shortcuts"
    | "storage"
    | "display"
    | "holidays"
    | "updates";

const appNavigation: { id: PageId; label: string; icon: LucideIcon }[] = [
    { id: "general", label: "常用设置", icon: List },
    { id: "shortcuts", label: "快捷键", icon: Keyboard },
    { id: "storage", label: "存储设置", icon: FileText },
    { id: "display", label: "显示设置", icon: Monitor },
    { id: "holidays", label: "节假日设置", icon: CalendarDays },
    { id: "updates", label: "更新与版本", icon: RefreshCw },
];

const toolNavigation: { id: string; label: string; color: string; icon?: LucideIcon; image?: string }[] = [
    ...builtins.filter(tool => tool.Settings || tool.shortcutSettings).map(tool =>
        ({ id: tool.id, label: tool.title, color: `var(--tool-${tool.id})`, image: tool.icon })),
];
const validSection = (id: string | null): id is string =>
    appNavigation.some(entry => entry.id === id) || toolNavigation.some(entry => entry.id === id);

function duplicateShortcutMessage() {
    return "快捷键已存在，请更换其他组合。";
}

export function SettingsPage({
    settings: initialSettings,
    onSettingsChanged,
    onBack,
}: {
    settings: AppSettings;
    onSettingsChanged: (settings: AppSettings) => void;
    onBack: () => void;
}) {
    const settings = initialSettings;
    const [page, setPage] = useState(() => {
        const requested = new URLSearchParams(window.location.search).get("section");
        return validSection(requested) ? requested : "general";
    });
    const [appGroupOpen, setAppGroupOpen] = useState(true);
    const [toolGroupOpen, setToolGroupOpen] = useState(true);
    const [error, setError] = useState("");
    const [restartPrompt, setRestartPrompt] = useState(false);
    const [restarting, setRestarting] = useState(false);
    const [checkingUpdate, setCheckingUpdate] = useState(false);
    const [updateMessage, setUpdateMessage] = useState("尚未检查更新。");
    const [updateVersion, setUpdateVersion] = useState<string | null>(null);
    const [latestVersion, setLatestVersion] = useState<string | null>(null);
    const [installingUpdate, setInstallingUpdate] = useState(false);
    const [appVersion, setAppVersion] = useState("");
    const [logDirectory, setLogDirectory] = useState("");
    const [reopenRevision, setReopenRevision] = useState(0);
    const [, setPreloadRevision] = useState(0);
    const [preloadErrors, setPreloadErrors] = useState<Record<string, string>>({});
    const [windowShortcuts, setWindowShortcuts] = useState<{ label: string; value: string }[] | null>(isTauri() ? null : []);
    const [registeredShortcuts, setRegisteredShortcuts] = useState<Record<string, string> | null>(null);
    const setThemeMode = useThemeStore((state) => state.setMode);
    useEffect(() => {
        if (!isTauri()) return;
        let active = true;
        let revision = 0;
        const stops: (() => void)[] = [];
        const refresh = () => {
            const request = ++revision;
            const read = (command: string) => invoke<{ label: string; value: string }[]>(command);
            void Promise.all([read("get_window_shortcuts"), read("get_registered_shortcuts")]).then(([entries, registered]) => {
                if (!active || request !== revision) return;
                setWindowShortcuts(entries);
                setRegisteredShortcuts(Object.fromEntries(registered.map(({ label, value }) => [label, value])));
            }).catch((reason: unknown) => {
                if (active && request === revision) {
                    setWindowShortcuts(null);
                    setRegisteredShortcuts(null);
                    setError(`无法读取快捷键：${String(reason)}`);
                }
            });
        };
        const names = ["app:settings-changed", "app:shortcut-registration-error", ...builtins.map(tool => `${tool.id}:settings-file-changed`)];
        void Promise.all(names.map(name => listen(name, refresh))).then(unlisteners => {
            if (!active) { unlisteners.forEach(stop => stop()); return; }
            stops.push(...unlisteners);
            refresh();
        }).catch((reason: unknown) => { if (active) setError(`无法监听快捷键变化：${String(reason)}`); });
        return () => { active = false; stops.forEach(stop => stop()); };
    }, [reopenRevision]);
    useEffect(() => {
        if (!isTauri()) return;
        let active = true;
        let stop: (() => void) | undefined;
        void listen<string>("app:shortcut-registration-error", ({ payload }) => { if (active) setError(payload); })
            .then(unlisten => { if (active) stop = unlisten; else unlisten(); });
        return () => { active = false; stop?.(); };
    }, []);

    useEffect(() => {
        let active = true;
        for (const tool of builtins) {
            void tool.loadSettings?.().then(() => {
                if (active) {
                    setPreloadErrors(previous => { const next = { ...previous }; delete next[tool.id]; return next; });
                    setPreloadRevision(revision => revision + 1);
                }
            }).catch(error => {
                if (active) setPreloadErrors(previous => ({ ...previous, [tool.id]: String(error) }));
            });
        }
        return () => { active = false; };
    }, [reopenRevision]);

    useEffect(() => {
        let active = true;
        let received = false;
        let unlisten: (() => void) | undefined;
        void getAppVersion().then((version) => { if (active) setAppVersion(version); }).catch(() => undefined);
        void getLogDirectory().then((path) => { if (active) setLogDirectory(path); }).catch(() => undefined);
        if (isTauri() && !environment.development) {
            const apply = (status: UpdateStatus) => {
                if (!active) return;
                setCheckingUpdate(status.checking);
                setUpdateVersion(status.version);
                setLatestVersion(status.latestVersion);
                setUpdateMessage(status.checking ? "正在检查更新…" : status.version
                    ? `发现新版本 v${status.version}。` : "未发现新版本。");
            };
            void listen<UpdateStatus>("app:update-status", ({ payload }) => {
                received = true;
                apply(payload);
            }).then((stop) => {
                if (!active) { stop(); return; }
                unlisten = stop;
                void getUpdateStatus().then((status) => {
                    if (!received && (status.checking || status.checked)) apply(status);
                }).catch(() => undefined);
            });
        }
        return () => { active = false; unlisten?.(); };
    }, []);

    useEffect(() => {
        let active = true;
        void loadSettingsPageSettings()
            .then(appSettings => { if (active) onSettingsChanged(appSettings); })
            .catch((reason: unknown) => { if (active) setError(String(reason)); });
        return () => { active = false; };
    }, [page, onSettingsChanged]);

    useEffect(() => {
        if (!isTauri() || environment.development) return;
        let active = true;
        let unlisten: (() => void) | undefined;
        void listen<{ downloaded: number; total: number | null }>("app:update-progress", ({ payload }) => {
            const amount = (payload.downloaded / 1024 / 1024).toFixed(1);
            const total = payload.total ? ` / ${(payload.total / 1024 / 1024).toFixed(1)} MB` : " MB";
            setUpdateMessage(`正在下载更新：${amount}${total}`);
        }).then((stop) => { if (active) unlisten = stop; else stop(); });
        return () => { active = false; unlisten?.(); };
    }, []);

    useEffect(() => {
        if (!isTauri()) return;
        let unlisten: (() => void) | undefined;
        let unmark: (() => void) | undefined;
        let active = true;
        void listen<string>("app:navigate-settings", (event) => {
            if (validSection(event.payload)) setPage(event.payload);
        }).then((stopListening) => {
            if (active) {
                unlisten = stopListening;
                unmark = windowReadiness.mark("settings-navigation");
            }
            else stopListening();
        });
        return () => { active = false; unmark?.(); unlisten?.(); };
    }, []);

    useEffect(() => {
        if (!isTauri()) return;
        let active = true;
        let unlisten: (() => void) | undefined;
        void listen("app:settings-reopened", () => {
            void loadSettingsPageSettings()
                .then(appSettings => {
                    if (!active) return;
                    onSettingsChanged(appSettings);
                    setReopenRevision(revision => revision + 1);
                }).catch((reason: unknown) => { if (active) setError(String(reason)); });
        }).then((stop) => { if (active) unlisten = stop; else stop(); });
        return () => { active = false; unlisten?.(); };
    }, [onSettingsChanged]);

    const commit: CommitSettings = async (next) => {
        const previous = settings;
        onSettingsChanged(next);
        setError("");
        let result;
        try {
            result = await saveAppSettings(next, previous);
        } catch (reason) {
            onSettingsChanged(await loadSettingsPageSettings().catch(() => previous));
            const message = String(reason);
            setError(message);
            return { status: "failed", message };
        }
        const { settings: saved, unsyncedWindows: windows, reloadError } = result;
        onSettingsChanged(saved);
        setThemeMode(saved.theme);
        if (!windows.length && reloadError === null) return { status: "saved" };
        const warnings = [];
        if (windows.length) warnings.push(`以下窗口未确认开发模式更新：${windows.join("、")}。请重新打开窗口或重启应用。`);
        if (reloadError !== null) warnings.push(`重新读取失败：${reloadError}。请重新打开设置以加载最新配置。`);
        setError(`设置已保存。${warnings.join(" ")}`);
        return { status: "partial", windows, reloadError };
    };

    const update = async <K extends keyof AppSettings>(
        key: K,
        value: AppSettings[K],
    ) => (await commit({ ...settings, [key]: value })).status !== "failed";

    const updateToolKey = (toolId: string, value: string) =>
        update("toolKeys", { ...settings.toolKeys, [toolId]: value });

    const updateGlobalShortcut = (toolId: string, value: string) =>
        update("toolGlobalShortcuts", {
            ...settings.toolGlobalShortcuts,
            [toolId]: value,
        });

    const validateGlobalShortcut = (candidate: string, toolId?: string) => {
        const canonical = canonicalShortcut(candidate);
        if (!canonical || canonical === "none") return null;
        const owner = toolId ?? "launcher";
        const registered = [
            ...Object.entries(settings.toolGlobalShortcuts),
            ["launcher", settings.leaderShortcut] as [string, string],
        ];
        if (!windowShortcuts) return "快捷键列表尚未就绪，请稍后重试。";
        const globals = registered.filter(([id, value]) => id !== owner && canonicalShortcut(value) === canonical)
            .map(([id]) => id === "launcher" ? "主界面全局快捷键" : `${builtins.find(tool => tool.id === id)?.title ?? id}全局快捷键`);
        const windows = windowShortcuts.filter(entry => canonicalShortcut(entry.value) === canonical).map(entry => entry.label);
        const conflicts = [...globals, ...windows];
        return conflicts.length ? `与 ${conflicts.join("、")} 冲突。` : null;
    };
    const globalShortcutConflict = (candidate: string) => {
        const canonical = canonicalShortcut(candidate);
        if (!canonical || canonical === "none") return null;
        const matches = [
            ["主界面全局快捷键", settings.leaderShortcut],
            ...Object.entries(settings.toolGlobalShortcuts).map(([id, value]) =>
                [`${builtins.find(tool => tool.id === id)?.title ?? id}全局快捷键`, value]),
        ].filter(([, value]) => canonicalShortcut(value) === canonical).map(([label]) => label);
        return matches.length ? `与 ${matches.join("、")} 冲突；对应全局快捷键不生效。` : null;
    };
    const globalShortcutStatus = (value: string, tool?: string) => {
        const conflict = validateGlobalShortcut(value, tool);
        if (conflict) return `${conflict} 当前不生效。`;
        const canonical = canonicalShortcut(value);
        if (!registeredShortcuts || !canonical || canonical === "none") return undefined;
        if (!environment.globalShortcuts) return "开发版默认不注册全局快捷键。可用 --dev-global-shortcuts 启动调试。";
        if (tool && settings.toolEnabled[tool] === false) return "工具已停用，快捷键未注册。";
        const actual = registeredShortcuts[tool ? `tool:${tool}` : "launcher"] ?? "";
        return canonicalShortcut(actual) === canonical ? undefined : "此组合未向系统注册，当前不生效。";
    };

    const validateToolKey = (candidate: string, toolId: string) => {
        const canonical = canonicalShortcut(candidate);
        return Object.entries(settings.toolKeys).some(
            ([id, value]) => id !== toolId && canonicalShortcut(value) === canonical,
        )
            ? duplicateShortcutMessage()
            : null;
    };

    const renderGeneral = () => (
        <>
            <SettingsSection title="启动与关闭">
                <SettingRow kind="toggle" label="启动时仅显示托盘图标">
                    <ToolSwitch
                        label="启动时仅显示托盘图标"
                        checked={settings.startMinimized}
                        onChange={(value) => update("startMinimized", value)}
                    />
                </SettingRow>
                {!environment.development && <SettingRow kind="toggle" label="开机自动启动">
                    <ToolSwitch
                        label="开机自动启动"
                        checked={settings.startAtLogin}
                        onChange={(value) => update("startAtLogin", value)}
                    />
                </SettingRow>}
                <SettingRow kind="toggle" label="显示工具状态提示">
                    <ToolSwitch
                        label="显示工具状态提示"
                        checked={settings.showToolNotifications}
                        onChange={(value) =>
                            update("showToolNotifications", value)
                        }
                    />
                </SettingRow>
            </SettingsSection>
            <SettingsSection title="窗口行为">
                <SettingRow kind="toggle" label="关闭窗口时释放内存" info="开启后关闭窗口将释放内存，下次打开时重新创建；关闭后保留常用窗口以加快打开速度，内存占用会增加。">
                    <ToolSwitch
                        label="关闭窗口时释放内存"
                        checked={settings.releaseMemoryOnWindowClose}
                        onChange={(value) => update("releaseMemoryOnWindowClose", value)}
                    />
                </SettingRow>
                <SettingRow kind="toggle" label="工具关闭后重新显示入口">
                    <ToolSwitch
                        label="工具关闭后重新显示入口"
                        checked={settings.returnToLauncherOnToolClose}
                        onChange={(value) =>
                            update("returnToLauncherOnToolClose", value)
                        }
                    />
                </SettingRow>
                <SettingRow kind="numeric" label="主界面组合键超时（毫秒）">
                    <ValidatedNumberSetting
                        key={settings.launcherTimeoutMilliseconds}
                        label="主界面组合键超时（毫秒）"
                        value={settings.launcherTimeoutMilliseconds}
                        min={250}
                        max={30000}
                        onSave={(value) => update("launcherTimeoutMilliseconds", value)}
                    />
                </SettingRow>
            </SettingsSection>
        </>
    );

    const renderShortcuts = () => (
        <>
            <SettingsSection title="主界面快捷键">
                <ShortcutRow
                    label="显示 / 隐藏主界面"
                    value={settings.leaderShortcut}
                    conflict={globalShortcutStatus(settings.leaderShortcut)}
                    onSave={(value) => update("leaderShortcut", value)}
                    validateCandidate={(candidate) => validateGlobalShortcut(candidate)}
                    allowModifiers
                    requireModifier
                />
            </SettingsSection>
            <SettingsSection title="通用操作">
                <ShortcutRow label="取消当前操作 / 逐层退出" value="Esc" />
            </SettingsSection>
        </>
    );

    const renderToolShortcutSettings = (tool: string) => {
        const builtin = builtins.find(entry => entry.id === tool);
        const fixed = builtin?.config.filter(entry => entry.kind === "shortcut" && !entry.editable) ?? [];
        return (
            <>
            <SettingsSection title="工具入口与窗口">
                <ShortcutRow
                    label="主界面快捷键"
                    value={settings.toolKeys[tool] ?? builtin?.defaultKey ?? ""}
                    conflict={validateToolKey(settings.toolKeys[tool] ?? builtin?.defaultKey ?? "", tool) ?? undefined}
                    onSave={(key) => updateToolKey(tool, key)}
                    validateCandidate={(candidate) => validateToolKey(candidate, tool)}
                />
                <ShortcutRow
                    label="全局快捷键"
                    value={settings.toolGlobalShortcuts[tool] ?? "None"}
                    conflict={globalShortcutStatus(settings.toolGlobalShortcuts[tool] ?? "None", tool)}
                    onSave={(key) => updateGlobalShortcut(tool, key)}
                    validateCandidate={(candidate) => validateGlobalShortcut(candidate, tool)}
                    allowModifiers
                    requireModifier
                    allowNone
                />
                {fixed.map(entry => <ShortcutRow key={entry.id} label={entry.name} value={String(entry.default)}
                    conflict={globalShortcutConflict(String(entry.default)) ?? undefined} />)}
            </SettingsSection>
            <SettingsSection title="存储目录">
                <PathRow path={toolDataDirectory(settings.dataRoot, tool)} label="当前数据目录" />
            </SettingsSection>
        </>
        );
    };

    const renderPage = () => {
        if (page === "holidays") return <HolidaySettingsPage onMessage={setError} />;
        if (page === "general") return renderGeneral();
        if (page === "shortcuts") return renderShortcuts();
        if (page === "storage") {
            return (
                <SettingsSection title="存储设置">
                    {settings.pendingDataRoot && <PathRow path={settings.dataRoot} label="当前根目录" />}
                    <PathRow
                        path={settings.pendingDataRoot ?? settings.dataRoot}
                        label={settings.pendingDataRoot ? "下次启动使用的根目录" : "当前根目录"}
                        info={settings.pendingDataRoot ? "新目录将在下次启动时生效，当前仍使用原目录。" : undefined}
                        editable
                        onChange={(path) => {
                            const pending = path === settings.dataRoot ? null : path;
                            if (pending === settings.pendingDataRoot) return;
                            void setPendingDataRoot(pending).then(() => {
                                onSettingsChanged({ ...settings, pendingDataRoot: pending });
                                setError("");
                                if (pending) setRestartPrompt(true);
                            }).catch((reason: unknown) => setError(String(reason)));
                        }}
                    />
                </SettingsSection>
            );
        }
        if (page === "display") {
            return (
                <>
                <SettingsSection title="外观与布局">
                    <SettingRow kind="select" label="应用主题">
                        <JuSelect
                            ariaLabel="应用主题"
                            value={settings.theme}
                            onValueChange={(value) =>
                                update("theme", value as AppSettings["theme"])
                            }
                            options={[
                                { value: "system", label: "跟随系统" },
                                { value: "light", label: "浅色" },
                                { value: "dark", label: "深色" },
                            ]}
                        />
                    </SettingRow>
                    <SettingRow kind="select" label="工具列表密度">
                        <JuSelect
                            ariaLabel="工具列表密度"
                            value={
                                settings.compactLauncher
                                    ? "compact"
                                    : "comfortable"
                            }
                            onValueChange={(value) =>
                                update("compactLauncher", value === "compact")
                            }
                            options={[
                                { value: "comfortable", label: "舒适" },
                                { value: "compact", label: "紧凑" },
                            ]}
                        />
                    </SettingRow>
                </SettingsSection>
                <SettingsSection title="工具管理">
                    <ToolOrderSettings order={settings.toolOrder ?? []} enabled={settings.toolEnabled ?? {}}
                        onChange={(toolOrder) => update("toolOrder", toolOrder)}
                        onToggle={async (id, enabled) => {
                            setError("");
                            try { onSettingsChanged(await setToolEnabled(id, enabled)); }
                            catch (reason) { setError(String(reason)); }
                        }} />
                </SettingsSection>
                </>
            );
        }
        if (page === "updates") {
            return (
                <div className={updates.updatesPage} data-settings-page="updates">
                    <SettingsSection title="版本信息">
                        <div className={updates.updateCardHeading}>
                            <img src={jujuIcon} alt="" width={40} height={40} />
                            <div className={updates.updateInfo}>
                                <div className={updates.updateVersion}>
                                    <strong>JuJu</strong>
                                    <span><span className="sr-only">当前版本 </span>{appVersion ? `v${appVersion}` : "—"}</span>
                                    <JuBadge variant={environment.development ? "warning" : "success"}>
                                        {environment.development && <CodeXml className="ju-icon-sm" aria-hidden="true" />}
                                        {environment.development ? "开发版" : "正式版"}
                                    </JuBadge>
                                </div>
                                <p className={updates.updateStatus} role="status">
                                    {environment.development ? "开发版不提供在线更新。" : updateMessage}
                                    {!environment.development && latestVersion && !updateVersion && !checkingUpdate &&
                                        <span>最新版本 v{latestVersion}</span>}
                                </p>
                            </div>
                            {!environment.development && <div className={updates.updateActions}>
                                <JuButton size="compact" variant="outline" loading={checkingUpdate} disabled={installingUpdate}
                                    onClick={() => {
                                        setCheckingUpdate(true);
                                        setUpdateMessage("正在检查更新…");
                                        void checkForUpdates().then((update) => {
                                            setUpdateVersion(update?.version ?? null);
                                            setUpdateMessage(update ? `发现新版本 v${update.version}。` : "未发现新版本。");
                                        }).catch((reason: unknown) => {
                                            setUpdateMessage(`检查失败：${String(reason)}`);
                                        }).finally(() => setCheckingUpdate(false));
                                    }}>
                                    {!checkingUpdate && <RefreshCw className="ju-icon-sm" aria-hidden="true" />}检查更新
                                </JuButton>
                                {updateVersion && <JuButton size="compact" loading={installingUpdate} disabled={checkingUpdate}
                                    onClick={() => {
                                        if (!window.confirm(`即将下载并安装 v${updateVersion}，安装前会检查并关闭工具窗口。继续吗？`)) return;
                                        setInstallingUpdate(true);
                                        setUpdateMessage("正在准备下载更新…");
                                        void installUpdate(updateVersion).catch((reason: unknown) => {
                                            setUpdateMessage(`更新未完成：${String(reason)}`);
                                        }).finally(() => setInstallingUpdate(false));
                                    }}>
                                    {!installingUpdate && <Download className="ju-icon-sm" aria-hidden="true" />}下载并安装
                                </JuButton>}
                            </div>}
                        </div>
                        {!environment.development && <SettingRow kind="toggle" label="自动检测新版本">
                            <ToolSwitch label="自动检测新版本" checked={settings.autoCheckUpdates}
                                onChange={(value) => update("autoCheckUpdates", value)} />
                        </SettingRow>}
                    </SettingsSection>
                    <SettingsSection title="故障排查">
                        <DiagnosticsPanel settings={settings} commit={commit} logDirectory={logDirectory} />
                    </SettingsSection>
                </div>
            );
        }
        const builtin = builtins.find(tool => tool.id === page);
        const Panel = builtin?.resolvedSettings();
        if (builtin?.Settings) return <>
            {renderToolShortcutSettings(page)}
            {Panel ? <Panel refresh={reopenRevision} reportError={setError} globalShortcutConflict={globalShortcutConflict} />
                : preloadErrors[page] ? <p role="alert">加载工具设置失败：{preloadErrors[page]}</p>
                    : <p role="status">正在加载工具设置…</p>}
        </>;
        return renderToolShortcutSettings(page);
    };

    return (
        <>
            <WindowFrame title="JuJu 设置" icon={jujuIcon} onClose={onBack}>
                <div className={styles.window}>
                    <JuScrollArea as="aside" className={styles.sidebar}>
                        <div className={styles.appNavGroup}>
                            <JuButton
                                variant="navHead"
                                onClick={() => setAppGroupOpen(!appGroupOpen)}
                            >
                                <span className={styles.navHeadInner}>
                                    <SettingsIcon className="ju-icon" />
                                    应用设置
                                </span>
                                <ChevronDown
                                    className={clsx(styles.navChevron, "ju-icon-sm")}
                                />
                            </JuButton>
                            {appGroupOpen && (
                                <div className={clsx(styles.subnav, styles.subnavApp)}>
                                    {appNavigation.map(
                                        ({ id, label, icon: Icon }) => (
                                            <JuButton
                                                key={id}
                                                variant={
                                                    page === id
                                                        ? "navigationActive"
                                                        : "navigation"
                                                }
                                                onClick={() => setPage(id)}
                                            >
                                                <Icon className="ju-icon" />
                                                {label}
                                            </JuButton>
                                        ),
                                    )}
                                </div>
                            )}
                        </div>
                        <div className={styles.toolsNavGroup}>
                            <JuButton
                                variant="navHead"
                                onClick={() => setToolGroupOpen(!toolGroupOpen)}
                            >
                                <span className={styles.navHeadInner}>
                                    <BriefcaseBusiness className="ju-icon" />
                                    工具设置
                                </span>
                                <ChevronDown
                                    className={clsx(styles.navChevron, "ju-icon-sm")}
                                />
                            </JuButton>
                            {toolGroupOpen && (
                                <div className={clsx(styles.subnav, styles.subnavTools)}>
                                    {toolNavigation.map((tool) => {
                                        const Icon = tool.icon ?? Puzzle;
                                        return <JuButton
                                            key={tool.id}
                                            variant={
                                                page === tool.id
                                                    ? "subnavActive"
                                                    : "subnav"
                                            }
                                            onClick={() => setPage(tool.id)}
                                        >
                                            {tool.image ? <img src={tool.image} className="ju-icon" alt="" /> : <Icon
                                                className="ju-icon"
                                                strokeWidth={1.8}
                                                style={{ color: tool.color }}
                                                aria-hidden="true"
                                            />}
                                            {tool.label}
                                        </JuButton>
                                    })}
                                </div>
                            )}
                        </div>
                    </JuScrollArea>
                    <JuScrollArea as="main" className={styles.contentMain} key={page}>
                        {error && (
                            <p className="ju-error" role="alert">
                                {error}
                            </p>
                        )}
                        {renderPage()}
                    </JuScrollArea>
                </div>
            </WindowFrame>
            <JuDialog
                title="重启 JuJu"
                description="切换数据目录需要重启 JuJu。选择稍后时，当前运行仍使用原目录；旧目录中的数据不会自动复制。"
                open={restartPrompt}
                onOpenChange={(open) => { if (!restarting) setRestartPrompt(open); }}
                footer={<>
                    <JuButton variant="outline" disabled={restarting} onClick={() => setRestartPrompt(false)}>稍后</JuButton>
                    <JuButton disabled={restarting} onClick={() => {
                        setRestarting(true);
                        void restartForDataRoot().then((started) => {
                            if (!started) {
                                setRestartPrompt(false);
                                setError("重启已取消，请处理未保存的内容后重试。");
                            }
                        }).catch((reason: unknown) => {
                            setRestartPrompt(false);
                            setError(`无法重启：${String(reason)}`);
                        }).finally(() => setRestarting(false));
                    }}>{restarting ? "正在重启…" : "重启"}</JuButton>
                </>}
            />
        </>
    );
}
