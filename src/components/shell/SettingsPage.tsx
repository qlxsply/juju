import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import {
    BriefcaseBusiness,
    ChevronDown,
    CalendarDays,
    Folder,
    FileText,
    Keyboard,
    List,
    Monitor,
    Pencil,
    RefreshCw,
    Settings as SettingsIcon,
    Puzzle,
    X,
    type LucideIcon,
} from "lucide-react";
import {
    JuButton,
    JuDialog,
    JuDialogClose,
    JuIconButton,
    JuInput,
    JuSelect,
    JuSwitch,
    JuTimePicker,
    ValidationIndicator,
} from "../ju";
import type { AppSettings } from "../../services/desktop";
import { windowReadiness } from "../../services/window-readiness";
import jujuIcon from "../../assets/icons/juju.png";
import jsonIcon from "../../assets/icons/json/64x64.png";
import totoIcon from "../../assets/icons/toto/64x64.png";
import { useTimeContext } from "../date-time/time-context";
import {
    chooseDataRoot,
    setPendingDataRoot,
    restartForDataRoot,
    checkForUpdates,
    installUpdate,
    openDataDirectory,
    openLogDirectory,
    getLogDirectory,
    getAppVersion,
    getUpdateStatus,
    saveAppSettings,
    setToolEnabled,
    saveTotoDefaultRemindMinutes,
    setStartAtLogin,
    type TotoToolSettings,
    defaultTotoToolSettings,
    loadTotoSettingsForSettings,
    loadSettingsPageSettings,
    saveTotoSettings,
    type UpdateStatus,
} from "../../services/desktop";
import { useThemeStore } from "../../design-system/theme-store";
import { useWindowDrag } from "../../hooks/useWindowDrag";
import { useWindowEscape } from "../../hooks/useWindowEscape";
import { HolidaySettingsPage } from "./HolidaySettingsPage";
import { ToolOrderSettings } from "./ToolOrderSettings";

type PageId =
    | "general"
    | "shortcuts"
    | "storage"
    | "display"
    | "holidays"
    | "updates"
    | "json"
    | "toto"
    | "echo"
    | "kairos";

const appNavigation: { id: PageId; label: string; icon: LucideIcon }[] = [
    { id: "general", label: "常用设置", icon: List },
    { id: "shortcuts", label: "快捷键", icon: Keyboard },
    { id: "storage", label: "存储设置", icon: FileText },
    { id: "display", label: "显示设置", icon: Monitor },
    { id: "holidays", label: "节假日设置", icon: CalendarDays },
    { id: "updates", label: "更新与版本", icon: RefreshCw },
];

const toolNavigation: { id: "json" | "toto" | "echo" | "kairos"; label: string; color: string; icon?: LucideIcon; image?: string }[] = [
    { id: "json" as const, label: "JSON 格式化", color: "var(--tool-json)", image: jsonIcon },
    { id: "toto" as const, label: "ToTo 日程", color: "var(--tool-toto)", image: totoIcon },
    { id: "echo" as const, label: "EchoHttp", color: "var(--tool-echo)", icon: Puzzle },
    { id: "kairos" as const, label: "Kairos", color: "var(--tool-kairos)", icon: Puzzle },
];

const jsonShortcutContexts = [
    ["Save", "Format", "FoldAll", "UnfoldAll", "New", "UnfoldLevel", "CopyMinified", "CopyFile", "EnterDiff"],
    ["Save", "Format", "FoldAll", "UnfoldAll", "New", "UnfoldLevel", "CopyMinified", "CopyFile", "EnterDiff", "CopyText"],
    ["Save", "Format", "FoldAll", "UnfoldAll", "New", "UnfoldLevel", "CopyMinified", "CopyFile", "EnterDiff", "Rename", "Delete"],
];

function canonicalShortcut(value: string) {
    return value.replace(/\s+/g, "").toLowerCase();
}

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
    const timeContext = useTimeContext();
    const [page, setPage] = useState<PageId>(() => {
        const requested = new URLSearchParams(window.location.search).get("section");
        const valid: PageId[] = ["general", "shortcuts", "storage", "display", "holidays", "updates", "json", "toto", "echo", "kairos"];
        return valid.includes(requested as PageId) ? requested as PageId : "general";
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
    const [totoSettings, setTotoSettings] =
        useState<TotoToolSettings>(defaultTotoToolSettings);
    const [dailyStartDraft, setDailyStartDraft] = useState("");
    const [dailyEndDraft, setDailyEndDraft] = useState("");
    const setThemeMode = useThemeStore((state) => state.setMode);
    const startWindowDrag = useWindowDrag();
    useWindowEscape(onBack);

    useEffect(() => {
        let active = true;
        let received = false;
        let unlisten: (() => void) | undefined;
        void getAppVersion().then((version) => { if (active) setAppVersion(version); }).catch(() => undefined);
        void getLogDirectory().then((path) => { if (active) setLogDirectory(path); }).catch(() => undefined);
        if (isTauri()) {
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
        void Promise.all([loadSettingsPageSettings(), loadTotoSettingsForSettings()])
            .then(([appSettings, loaded]) => {
                if (!active) return;
                onSettingsChanged(appSettings);
                setTotoSettings(loaded);
                setDailyStartDraft(loaded.daily_review_start_time ?? "");
                setDailyEndDraft(loaded.daily_review_end_time ?? "");
            })
            .catch((reason: unknown) => { if (active) setError(String(reason)); });
        return () => { active = false; };
    }, [page, onSettingsChanged]);

    useEffect(() => {
        if (!isTauri()) return;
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
            const valid: PageId[] = ["general", "shortcuts", "storage", "display", "holidays", "updates", "json", "toto", "echo", "kairos"];
            if (valid.includes(event.payload as PageId)) setPage(event.payload as PageId);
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
            void Promise.all([loadSettingsPageSettings(), loadTotoSettingsForSettings()])
                .then(([appSettings, loaded]) => {
                    if (!active) return;
                    onSettingsChanged(appSettings);
                    setTotoSettings(loaded);
                    setDailyStartDraft(loaded.daily_review_start_time ?? "");
                    setDailyEndDraft(loaded.daily_review_end_time ?? "");
                }).catch((reason: unknown) => { if (active) setError(String(reason)); });
        }).then((stop) => { if (active) unlisten = stop; else stop(); });
        return () => { active = false; unlisten?.(); };
    }, [onSettingsChanged]);

    const commit = async (next: AppSettings): Promise<boolean> => {
        const previous = settings;
        onSettingsChanged(next);
        setError("");
        try {
            if (next.startAtLogin !== previous.startAtLogin) {
                await setStartAtLogin(next.startAtLogin);
            }
            await saveAppSettings(next);
            const saved = await loadSettingsPageSettings();
            onSettingsChanged(saved);
            setThemeMode(saved.theme);
            return true;
        } catch (reason) {
            onSettingsChanged(previous);
            if (next.startAtLogin !== previous.startAtLogin) {
                await setStartAtLogin(previous.startAtLogin).catch(
                    () => undefined,
                );
            }
            setError(String(reason));
            return false;
        }
    };

    const update = <K extends keyof AppSettings>(
        key: K,
        value: AppSettings[K],
    ) => commit({ ...settings, [key]: value });

    const updateToolSetting = (
        toolId: string,
        key: string,
        value: unknown,
    ) => {
        const current = settings.toolSettings[toolId] ?? {};
        update("toolSettings", {
            ...settings.toolSettings,
            [toolId]: { ...current, [key]: value },
        });
    };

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
        return registered.some(
            ([id, value]) => id !== owner && canonicalShortcut(value) === canonical,
        )
            ? duplicateShortcutMessage()
            : null;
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
                <SettingRow kind="toggle" label="开机自动启动">
                    <ToolSwitch
                        label="开机自动启动"
                        checked={settings.startAtLogin}
                        onChange={(value) => update("startAtLogin", value)}
                    />
                </SettingRow>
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
            <SettingsSection title="全局快捷键">
                <ShortcutRow
                    label="显示 / 隐藏主界面"
                    value={settings.leaderShortcut}
                    onSave={(value) => update("leaderShortcut", value)}
                    validateCandidate={(candidate) => validateGlobalShortcut(candidate)}
                    allowModifiers
                    requireModifier
                />
            </SettingsSection>
        </>
    );

    const renderJsonSettings = () => {
        const value = settings.toolSettings.json ?? {};
        const shortcutValues: Record<string, string> = {
            Save: "Alt+S",
            Format: "Alt+F",
            FoldAll: "Alt+Q",
            UnfoldAll: "Alt+W",
            New: "Alt+A",
            UnfoldLevel: "Alt+E",
            CopyText: "Ctrl+C",
            CopyMinified: "Ctrl+Shift+C",
            CopyFile: "Ctrl+Alt+Shift+C",
            EnterDiff: "Alt+D",
            Rename: "Alt+R",
            Delete: "Delete",
            ...((value.shortcuts ?? {}) as Record<string, string>),
        };
        const updateJson = (key: string, next: string | number | boolean) =>
            updateToolSetting("json", key, next);
        const updateJsonShortcut = (key: string, next: string) =>
            update("toolSettings", {
                ...settings.toolSettings,
                json: {
                    ...value,
                    shortcuts: { ...shortcutValues, [key]: next },
                },
            });
        const updateJsonGlobalShortcut = (next: string) =>
            commit({
                ...settings,
                toolGlobalShortcuts: {
                    ...settings.toolGlobalShortcuts,
                    json: next,
                },
                toolSettings: {
                    ...settings.toolSettings,
                    json: { ...value, globalShortcut: next },
                },
            });
        const validateJsonShortcut = (command: string, candidate: string) => {
            const canonical = canonicalShortcut(candidate);
            if (!canonical || canonical === "none") return null;
            if (canonical === "f5" || canonical === "escape" || canonical === "esc") return "F5 和 Esc 已由工具保留。";
            return jsonShortcutContexts
                .filter((context) => context.includes(command))
                .some((context) => context.some((other) =>
                    other !== command && canonicalShortcut(shortcutValues[other] ?? "") === canonical,
                ))
                ? duplicateShortcutMessage()
                : null;
        };
        const windowShortcuts: [string, string, string][] = [
            ["保存", "Save", "Alt+S"],
            ["格式化", "Format", "Alt+F"],
            ["折叠", "FoldAll", "Alt+Q"],
            ["展开", "UnfoldAll", "Alt+W"],
            ["新建", "New", "Alt+A"],
            ["逐层展开", "UnfoldLevel", "Alt+E"],
            ["复制压缩文本", "CopyMinified", "Ctrl+Shift+C"],
            ["复制文件", "CopyFile", "Ctrl+Alt+Shift+C"],
            ["进入对比", "EnterDiff", "Alt+D"],
        ];
        const renderShortcutGroup = (
            title: string,
            rows: [string, string, string][],
        ) => (
            <SettingsSection title={title}>
                {rows.map(([label, key, fallback]) => (
                    <ShortcutRow
                        key={key}
                        label={label}
                        value={String(shortcutValues[key] ?? fallback)}
                        onSave={(next) => updateJsonShortcut(key, next)}
                        validateCandidate={(candidate) => validateJsonShortcut(key, candidate)}
                        allowModifiers
                    />
                ))}
            </SettingsSection>
        );
        return (
            <>
                <SettingsSection title="工具入口">
                    <ShortcutRow
                        label="主界面快捷键"
                        value={settings.toolKeys.json ?? "J"}
                        onSave={(key) => updateToolKey("json", key)}
                        validateCandidate={(candidate) => validateToolKey(candidate, "json")}
                    />
                    <ShortcutRow
                        label="全局快捷键"
                        value={String(value.globalShortcut ?? "None")}
                        onSave={updateJsonGlobalShortcut}
                        validateCandidate={(candidate) => validateGlobalShortcut(candidate, "json")}
                        allowModifiers
                        requireModifier
                        allowNone
                    />
                </SettingsSection>
                <SettingsSection title="窗口与进程">
                    <SettingRow kind="toggle" label="默认最大化打开">
                        <ToolSwitch label="默认最大化打开" checked={Boolean(value.openMaximized ?? false)} onChange={(next) => updateJson("openMaximized", next)} />
                    </SettingRow>
                </SettingsSection>
                <SettingsSection title="编辑设置">
                    <SettingRow kind="numeric" label="自动保存延迟（毫秒）">
                        <ValidatedNumberSetting
                            key={Number(value.autosaveDelayMilliseconds ?? 800)}
                            label="自动保存延迟（毫秒）"
                            min={100}
                            max={10000}
                            value={Number(value.autosaveDelayMilliseconds ?? 800)}
                            onSave={(delay) => updateJson("autosaveDelayMilliseconds", delay)}
                        />
                    </SettingRow>
                    <SettingRow kind="numeric" label="缩进空格数">
                        <ValidatedNumberSetting
                            key={Number(value.indentSize ?? 2)}
                            label="缩进空格数"
                            min={1}
                            max={8}
                            value={Number(value.indentSize ?? 2)}
                            onSave={(indent) => updateJson("indentSize", indent)}
                        />
                    </SettingRow>
                </SettingsSection>
                <SettingsSection title="存储目录">
                    <PathRow path={`${settings.dataRoot}\\tools\\json`} />
                </SettingsSection>
                {renderShortcutGroup("编辑模式窗口快捷键", windowShortcuts)}
                {renderShortcutGroup("编辑器快捷键", [
                    ["复制文本", "CopyText", "Ctrl+C"],
                ])}
                {renderShortcutGroup("文件列表快捷键", [
                    ["重命名", "Rename", "Alt+R"],
                    ["删除", "Delete", "Delete"],
                ])}
            </>
        );
    };

    const renderTotoSettings = () => {
        const value = totoSettings;
        const localShortcutKeys = [
            "shortcut_add",
            "shortcut_history",
            "shortcut_refresh",
            "shortcut_detail",
            "shortcut_edit",
            "shortcut_complete",
            "shortcut_cancel",
        ];
        const updateToto = (key: string, nextValue: string | number | boolean) => {
            const next = { ...value, [key]: String(nextValue) };
            setTotoSettings(next);
            return (async () => {
                try {
                    if (key === "hotkey") {
                        const shortcuts = {
                            ...settings.toolGlobalShortcuts,
                            toto: String(nextValue),
                        };
                        const committed = await commit({
                            ...settings,
                            toolGlobalShortcuts: shortcuts,
                        });
                        if (!committed) {
                            setTotoSettings(value);
                            return false;
                        }
                    }
                    await saveTotoSettings(next);
                    const saved = await loadTotoSettingsForSettings();
                    setTotoSettings(saved);
                    setDailyStartDraft(saved.daily_review_start_time ?? "");
                    setDailyEndDraft(saved.daily_review_end_time ?? "");
                    return true;
                } catch (reason) {
                    setTotoSettings(value);
                    if (key === "daily_review_start_time") {
                        setDailyStartDraft(value.daily_review_start_time ?? "");
                    }
                    if (key === "daily_review_end_time") {
                        setDailyEndDraft(value.daily_review_end_time ?? "");
                    }
                    if (key === "hotkey") {
                        await commit({
                            ...settings,
                            toolGlobalShortcuts: {
                                ...settings.toolGlobalShortcuts,
                                toto: value.hotkey ?? "None",
                            },
                        });
                    }
                    setError(String(reason));
                    return false;
                }
            })();
        };
        return (
            <>
                <SettingsSection title="工具入口">
                    <ShortcutRow
                        label="主界面快捷键"
                        value={settings.toolKeys.toto ?? "T"}
                        onSave={(key) => updateToolKey("toto", key)}
                        validateCandidate={(candidate) => validateToolKey(candidate, "toto")}
                    />
                    <ShortcutRow
                        label="全局快捷键"
                        value={value.hotkey ?? "None"}
                        onSave={(key) => updateToto("hotkey", key)}
                        validateCandidate={(candidate) => validateGlobalShortcut(candidate, "toto")}
                        allowModifiers
                        requireModifier
                        allowNone
                    />
                </SettingsSection>
                <SettingsSection title="提醒设置">
                    <SettingRow kind="numeric" label="默认提前提醒分钟">
                        <TotoReminderMinutes
                            key={totoSettings.default_remind_minutes ?? "5"}
                            minutes={totoSettings.default_remind_minutes ?? "5"}
                            onSaved={(minutes) =>
                                setTotoSettings((previous) => ({
                                    ...previous,
                                    default_remind_minutes: String(minutes),
                                }))
                            }
                        />
                    </SettingRow>
                </SettingsSection>
                <SettingsSection title="每日事项盘点">
                    <SettingRow kind="time" label="开始盘点">
                        <JuTimePicker
                            label="开始盘点"
                            {...timeContext}
                            labelHidden
                            value={dailyStartDraft}
                            onBlur={(time) =>
                                updateToto(
                                    "daily_review_start_time",
                                    time ?? "",
                                )
                            }
                            onChange={(time) => setDailyStartDraft(time ?? "")}
                        />
                    </SettingRow>
                    <SettingRow kind="time" label="结束盘点">
                        <JuTimePicker
                            label="结束盘点"
                            {...timeContext}
                            labelHidden
                            value={dailyEndDraft}
                            onBlur={(time) =>
                                updateToto(
                                    "daily_review_end_time",
                                    time ?? "",
                                )
                            }
                            onChange={(time) => setDailyEndDraft(time ?? "")}
                        />
                    </SettingRow>
                    <SettingRow kind="toggle" label="仅工作日提醒">
                        <ToolSwitch
                            label="仅工作日提醒"
                            checked={String(value.daily_review_workdays ?? "0") === "1"}
                            onChange={(next) => updateToto("daily_review_workdays", next ? "1" : "0")}
                        />
                    </SettingRow>
                </SettingsSection>
                <SettingsSection title="快捷键">
                    {([
                        ["新增", "shortcut_add", "Alt+A"],
                        ["历史", "shortcut_history", "Alt+Q"],
                        ["刷新", "shortcut_refresh", "Alt+R"],
                        ["详情", "shortcut_detail", "Alt+D"],
                        ["编辑", "shortcut_edit", "Alt+E"],
                        ["完成", "shortcut_complete", "Alt+F"],
                        ["取消", "shortcut_cancel", "Alt+C"],
                    ] as const).map(([label, key, fallback]) => (
                        <ShortcutRow
                            key={key}
                            label={label}
                            value={String(value[key] ?? fallback)}
                            onSave={(next) => updateToto(key, next)}
                            validateCandidate={(candidate) => localShortcutKeys.some((other) =>
                                other !== key && canonicalShortcut(value[other] ?? "") === canonicalShortcut(candidate),
                            ) ? duplicateShortcutMessage() : null}
                            allowModifiers
                        />
                    ))}
                </SettingsSection>
                <SettingsSection title="存储目录">
                    <PathRow path={`${settings.dataRoot}\\tools\\toto`} />
                </SettingsSection>
            </>
        );
    };

    const renderPlaceholderToolSettings = (tool: string) => {
        return (
            <>
            <SettingsSection title="工具入口">
                <ShortcutRow
                    label="主界面快捷键"
                    value={settings.toolKeys[tool] ?? ""}
                    onSave={(key) => updateToolKey(tool, key)}
                    validateCandidate={(candidate) => validateToolKey(candidate, tool)}
                />
                <ShortcutRow
                    label="全局快捷键"
                    value={settings.toolGlobalShortcuts[tool] ?? "None"}
                    onSave={(key) => updateGlobalShortcut(tool, key)}
                    validateCandidate={(candidate) => validateGlobalShortcut(candidate, tool)}
                    allowModifiers
                    requireModifier
                    allowNone
                />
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
                    <PathRow
                        path={settings.pendingDataRoot ?? settings.dataRoot}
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
                        onChange={(toolOrder) => commit({ ...settings, toolOrder })}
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
                <>
                    <section className="update-card">
                        <div className="update-versions">
                            <div><span>当前版本</span><strong>{appVersion ? `v${appVersion}` : "—"}</strong></div>
                            <div><span>检测到的最新版本</span><strong>{latestVersion ? `v${latestVersion}` : "—"}</strong></div>
                        </div>
                        <p className="update-status" role="status">{updateMessage}</p>
                        <div className="update-actions">
                            <JuButton size="compact" variant="outline" loading={checkingUpdate} disabled={installingUpdate || checkingUpdate}
                                onClick={() => {
                                    setCheckingUpdate(true);
                                    setUpdateMessage("正在检查更新…");
                                    void checkForUpdates().then((update) => {
                                        setUpdateVersion(update?.version ?? null);
                                        setUpdateMessage(update ? `发现新版本 v${update.version}。` : "未发现新版本。");
                                    }).catch((reason: unknown) => {
                                        setUpdateMessage(`检查失败：${String(reason)}`);
                                    }).finally(() => setCheckingUpdate(false));
                                }}>检查更新</JuButton>
                            {updateVersion && <JuButton size="compact" loading={installingUpdate} disabled={checkingUpdate}
                                onClick={() => {
                                    if (!window.confirm(`即将下载并安装 v${updateVersion}，安装前会检查并关闭工具窗口。继续吗？`)) return;
                                    setInstallingUpdate(true);
                                    setUpdateMessage("正在准备下载更新…");
                                    void installUpdate(updateVersion).catch((reason: unknown) => {
                                        setUpdateMessage(`更新未完成：${String(reason)}`);
                                    }).finally(() => setInstallingUpdate(false));
                                }}>下载并安装</JuButton>}
                        </div>
                    </section>
                    <SettingsSection title="更新设置">
                        <SettingRow kind="toggle" label="自动检测新版本">
                            <ToolSwitch label="自动检测新版本" checked={settings.autoCheckUpdates}
                                onChange={(value) => update("autoCheckUpdates", value)} />
                        </SettingRow>
                    </SettingsSection>
                    <SettingsSection title="故障排查">
                        <SettingRow kind="toggle" label="开启调试日志">
                            <ToolSwitch label="开启调试日志" checked={settings.debugLogging}
                                onChange={(value) => update("debugLogging", value)} />
                        </SettingRow>
                        <PathRow path={logDirectory} label="应用日志" onOpen={openLogDirectory} />
                    </SettingsSection>
                </>
            );
        }
        if (page === "json") return renderJsonSettings();
        if (page === "toto") return renderTotoSettings();
        return renderPlaceholderToolSettings(page);
    };

    return (
        <div className="settings-stage">
            <div className="window settings-window">
                <header
                    className="titlebar settings-titlebar draggable-titlebar"
                    onMouseDown={startWindowDrag}
                >
                    <div className="brand">
                        <img className="app-brand-icon" src={jujuIcon} alt="" />
                        JuJu 设置
                    </div>
                    <JuIconButton label="关闭设置" onMouseDown={(event) => event.stopPropagation()} onClick={onBack}>
                        <X size={19} />
                    </JuIconButton>
                </header>
                <div className="settings-body">
                    <aside className="settings-sidebar">
                        <div className="app-nav-group">
                            <JuButton
                                variant="navHead"
                                onClick={() => setAppGroupOpen(!appGroupOpen)}
                            >
                                <span className="nav-head-inner">
                                    <SettingsIcon size={17} />
                                    应用设置
                                </span>
                                <ChevronDown
                                    className="nav-chevron"
                                    size={15}
                                />
                            </JuButton>
                            {appGroupOpen && (
                                <div className="settings-subnav settings-subnav-app">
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
                                                <Icon size={17} />
                                                {label}
                                            </JuButton>
                                        ),
                                    )}
                                </div>
                            )}
                        </div>
                        <div className="tools-nav-group">
                            <JuButton
                                variant="navHead"
                                onClick={() => setToolGroupOpen(!toolGroupOpen)}
                            >
                                <span className="nav-head-inner">
                                    <BriefcaseBusiness size={17} />
                                    工具设置
                                </span>
                                <ChevronDown
                                    className="nav-chevron"
                                    size={15}
                                />
                            </JuButton>
                            {toolGroupOpen && (
                                <div className="settings-subnav settings-subnav-tools">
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
                                            {tool.image ? <img className="settings-tool-icon" src={tool.image} width={17} height={17} alt="" /> : <Icon
                                                className="settings-tool-icon"
                                                size={17}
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
                    </aside>
                    <main className="settings-content-main" key={page}>
                        {error && (
                            <p className="settings-error" role="alert">
                                {error}
                            </p>
                        )}
                        {renderPage()}
                    </main>
                </div>
            </div>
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
        </div>
    );
}

function SettingsSection({
    title,
    children,
}: {
    title: string;
    children: ReactNode;
}) {
    return (
        <section className="settings-section">
            <h3 className="settings-section-title">{title}</h3>
            <div className="settings-group">{children}</div>
        </section>
    );
}

function SettingRow({
    label,
    children,
    description,
    info,
    kind = "control",
}: {
    label: string;
    children: ReactNode;
    description?: string;
    info?: string;
    kind?: "control" | "toggle" | "numeric" | "time" | "select" | "shortcut" | "status" | "info";
}) {
    const fieldId = useId();
    return (
        <div className={`setting-row setting-row--${kind}`}>
            <div className="setting-label">
                <span className="ju-field-heading">{label}{info && <ValidationIndicator fieldId={fieldId} messages={[{ level: "info", text: info }]} />}</span>
                {description && (
                    <div className="setting-description">{description}</div>
                )}
            </div>
            <div className="setting-control">{children}</div>
        </div>
    );
}
function ValidatedNumberSetting({
    label,
    value,
    min,
    max,
    onSave,
}: {
    label: string;
    value: number;
    min: number;
    max: number;
    onSave: (value: number) => unknown;
}) {
    const [draft, setDraft] = useState(String(value));
    const [error, setError] = useState("");
    const commit = () => {
        const parsed = Number(draft);
        if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
            setDraft(String(value));
            setError(`请输入 ${min} 到 ${max} 之间的整数。`);
            return;
        }
        setError("");
        onSave(parsed);
    };
    return (
        <JuInput
            label={label}
            labelHidden
            type="number"
            min={min}
            max={max}
            step={1}
            value={draft}
            error={error}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
                if (event.key !== "Escape" || (draft === String(value) && !error)) return;
                event.preventDefault();
                event.stopPropagation();
                setDraft(String(value));
                setError("");
            }}
            onBlur={commit}
        />
    );
}

function ToolSwitch({
    label,
    checked,
    onChange,
}: {
    label: string;
    checked: boolean;
    onChange: (value: boolean) => void;
}) {
    return (
        <JuSwitch
            ariaLabel={label}
            checked={checked}
            onCheckedChange={onChange}
        />
    );
}

function PathRow({
    path,
    label,
    onOpen,
    info,
    editable = false,
    onChange,
}: {
    path: string;
    label?: string;
    onOpen?: () => Promise<void>;
    info?: string;
    editable?: boolean;
    onChange?: (path: string) => void;
}) {
    const [error, setError] = useState("");
    const fieldId = useId();
    return (
        <>
        <div className="setting-row setting-row--path">
            <div className="setting-label path-label">
                <span className="path-name">{label ?? (editable ? "根目录" : "数据目录")}</span>
                {info && <ValidationIndicator fieldId={fieldId} messages={[{ level: "info", text: info }]} />}
                <span className="path-value" title={path}>{path}</span>
            </div>
            <div className="setting-control">
                <JuIconButton
                    label="打开目录"
                    title="在文件资源管理器中打开目录"
                    disabled={!path}
                    onClick={() => {
                        setError("");
                        void (onOpen ? onOpen() : openDataDirectory(path)).catch((reason: unknown) => setError(String(reason)));
                    }}
                >
                    <Folder size={19} strokeWidth={1.8} aria-hidden="true" />
                </JuIconButton>
                {editable && (
                    <JuIconButton
                        label="修改路径"
                        onClick={() =>
                            void chooseDataRoot().then(
                                (selected) => selected && onChange?.(selected),
                            )
                        }
                    >
                        <Pencil size={19} />
                    </JuIconButton>
                )}
            </div>
        </div>
        {error && <p className="settings-error" role="alert">{error}</p>}
        </>
    );
}

function ShortcutRow({
    label,
    value,
    onSave,
    allowModifiers = false,
    requireModifier = false,
    allowNone = false,
    validateCandidate,
}: {
    label: string;
    value: string;
    onSave: (value: string) => unknown | Promise<unknown>;
    allowModifiers?: boolean;
    requireModifier?: boolean;
    allowNone?: boolean;
    validateCandidate?: (value: string) => string | null;
}) {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState(value);
    const [error, setError] = useState("");
    const shortcutInputId = useId();
    const pendingErrorFocus = useRef(false);
    const [submitAttempt, setSubmitAttempt] = useState(0);
    useEffect(() => {
        if (!error || !pendingErrorFocus.current) return;
        pendingErrorFocus.current = false;
        const input = document.getElementById(shortcutInputId);
        input?.focus();
        document.dispatchEvent(new CustomEvent("juju:show-validation", { detail: shortcutInputId }));
    }, [error, shortcutInputId, submitAttempt]);
    const capture = (event: KeyboardEvent<HTMLInputElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
            setOpen(false);
            return;
        }
        if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
        const modifiers = [
            event.ctrlKey ? "Ctrl" : "",
            event.altKey ? "Alt" : "",
            event.shiftKey ? "Shift" : "",
            event.metaKey ? "Win" : "",
        ].filter(Boolean);
        const key =
            event.key === " "
                ? "Space"
                : event.key.length === 1
                  ? event.key.toUpperCase()
                  : event.key;
        if (!allowModifiers && (modifiers.length > 0 || key.length !== 1)) {
            setError("此快捷键只能使用单个字母或数字。");
            return;
        }
        if (requireModifier && modifiers.length === 0) {
            setError("主界面快捷键必须包含修饰键。");
            return;
        }
        const next = [...modifiers, key].join(" + ");
        setDraft(next);
        setError(validateCandidate?.(next) ?? "");
    };

    const submit = async () => {
        pendingErrorFocus.current = true;
        setSubmitAttempt((attempt) => attempt + 1);
        if (!draft && !allowNone) {
            setError("此快捷键不能清空。");
            return;
        }
        const validationError = validateCandidate?.(draft);
        if (validationError) {
            setError(validationError);
            return;
        }
        const result = await onSave(draft || "None");
        if (result === false) {
            setError("快捷键已存在或无法注册，请更换其他组合。");
            return;
        }
        if (typeof result === "string" && result) {
            setError(result);
            return;
        }
        pendingErrorFocus.current = false;
        setOpen(false);
    };

    return (
        <SettingRow kind="shortcut" label={label}>
            <span className="shortcut-value">
                {(value || "None").split("+").map((key, index) => (
                    <kbd key={`${key}-${index}`}>{key.trim()}</kbd>
                ))}
                <JuDialog
                    title="设置快捷键"
                    description="点击输入框后按下需要使用的快捷键组合。"
                    trigger={
                        <JuIconButton
                            label={`修改${label}`}
                            onClick={() => {
                                setDraft(value);
                                setError("");
                                setOpen(true);
                            }}
                        >
                            <Pencil size={19} />
                        </JuIconButton>
                    }
                    open={open}
                    onOpenChange={setOpen}
                    footer={
                        <>
                            <JuDialogClose>
                                <JuButton variant="outline">取消</JuButton>
                            </JuDialogClose>
                            {allowNone && (
                                <JuButton
                                    variant="ghost"
                                    onClick={() => {
                                        setDraft("");
                                        void Promise.resolve(onSave("None"))
                                            .then((result) => {
                                                if (result !== false) setOpen(false);
                                                else setError("快捷键已存在或无法注册，请更换其他组合。");
                                            })
                                            .catch((reason: unknown) =>
                                                setError(String(reason)),
                                            );
                                    }}
                                >
                                    清除
                                </JuButton>
                            )}
                            <JuButton onClick={() => void submit()}>
                                保存
                            </JuButton>
                        </>
                    }
                >
                    <JuInput
                        id={shortcutInputId}
                        label="新的快捷键"
                        labelHidden
                        value={draft}
                        readOnly
                        error={error}
                        onKeyDown={capture}
                        placeholder="按下快捷键"
                    />
                </JuDialog>
            </span>
        </SettingRow>
    );
}

function TotoReminderMinutes({
    minutes,
    onSaved,
}: {
    minutes: string;
    onSaved: (minutes: number) => void;
}) {
    const [value, setValue] = useState(minutes);
    const [error, setError] = useState("");
    const savedValue = useRef(minutes);
    const save = async () => {
        try {
            await saveTotoDefaultRemindMinutes(Number(value));
            savedValue.current = value;
            onSaved(Number(value));
            setError("");
        } catch (reason) {
            setError(String(reason));
        }
    };
    return (
        <div>
            <JuInput
                label="默认提醒提前分钟"
                labelHidden
                type="number"
                min={0}
                step={1}
                value={value}
                onChange={(event) => setValue(event.currentTarget.value)}
                onKeyDown={(event) => {
                    if (event.key !== "Escape" || (value === savedValue.current && !error)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    setValue(savedValue.current);
                    setError("");
                }}
                onBlur={() => void save()}
            />
            {error && <p className="settings-error">{error}</p>}
        </div>
    );
}
