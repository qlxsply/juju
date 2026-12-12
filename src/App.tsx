import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { Settings as SettingsIcon } from "lucide-react";
import { invoke } from "./services/invoke";
import jujuIcon from "./assets/icons/juju.png";
import { orderedTools, toolCatalog } from "./tools/catalog";
import { builtinRoute, findBuiltin } from "./tools/builtins";
import { launcherTabWrapIndex } from "./tools/launcher-focus.mjs";
import { toolCloseCoordinator } from "./services/tool-close";
import { windowReadiness } from "./services/window-readiness";
import { JuButton, JuCheckbox, JuEmptyState, JuInput, JuIconButton, JuSelect, JuStatusBar, JuSwitch } from "./components/ju";
import { useThemeStore } from "./design-system/theme-store";
import { TimeContextProvider } from "./components/date-time/time-context-provider";
import { SettingsPage as ReferenceSettingsPage } from "./components/shell/SettingsPage";
import { useWindowDrag } from "./hooks/useWindowDrag";
import appDeclarations from "./app/config-declarations.json";
import { configDefault } from "./sdk/config-defaults";
import { matchesShortcut } from "./sdk/shortcuts";
import type { ReactNode } from "react";
import {
    chooseDataRoot,
    notifyIssue,
    isTauri,
    hideMainWindow,
    loadAppSettings,
    closeCurrentToolWindow,
    openToolWindow,
    saveAppSettings,
    openSettingsWindow,
    showMainWindow,
    type AppSettings,
    defaultAppSettings,
} from "./services/desktop";

function reportIssue(message: string) {
    void notifyIssue(message).catch((error: unknown) => console.error(message, error));
}

function BuiltinContent({ children }: { children: ReactNode }) {
    useEffect(() => windowReadiness.mark("builtin-content"), []);
    return children;
}

export function App() {
    return <AppContent />;
}

function AppContent() {
    const nativeLabel = isTauri() ? getCurrentWindow().label : "";
    const [builtin] = useState(() => builtinRoute(window.location.search));
    const [view, setView] = useState(() => {
        if (builtin) return "builtin";
        if (
            nativeLabel === "settings" ||
            new URLSearchParams(window.location.search).get("window") ===
                "settings"
        ) {
            return "settings";
        }
        if (
            new URLSearchParams(window.location.search).get("window") === "tool"
        ) {
            return "tool";
        }
        return "launcher";
    });
    const closingRef = useRef(false);
    const [appSettings, setAppSettings] =
        useState<AppSettings>(defaultAppSettings);
    const [launcherSettingsLoaded, setLauncherSettingsLoaded] = useState(false);
    const [launcherSettingsError, setLauncherSettingsError] = useState("");

    useEffect(() => {
        if (!isTauri()) return;
        let active = true;
        let listenersReady = false;
        let readySent = false;
        const stops: (() => void)[] = [];
        const track = (stop: () => void) => { if (active) stops.push(stop); else stop(); };
        const window = getCurrentWindow();
        const instance = new URLSearchParams(globalThis.location.search).get("instance");
        const prerequisites = builtin?.window.ready ?? [];
        const requiresGuard = prerequisites.includes("guard");
        const signalReady = () => {
            if (!active || !instance || readySent || !listenersReady
                || (builtin && !windowReadiness.has("builtin-content"))
                || (requiresGuard && !toolCloseCoordinator.hasGuards())
                || prerequisites.some(requirement => requirement !== "guard" && !windowReadiness.has(requirement))
                || (nativeLabel === "main"
                    && (!windowReadiness.has("launcher-settings") || !windowReadiness.has("launcher-keyboard")))
                || (nativeLabel === "settings" && !windowReadiness.has("settings-navigation"))) return;
            readySent = true;
            void invoke("complete_window_ready", { instance }).catch((error: unknown) => {
                console.error("无法确认工具窗口已就绪：", error);
            });
        };
        const unsubscribeGuard = toolCloseCoordinator.subscribe(signalReady);
        const unsubscribeReadiness = windowReadiness.subscribe(signalReady);
        const diagnostic = globalThis.setTimeout(() => {
            if (!active || readySent || !instance) return;
            void invoke("report_window_readiness", {
                instance,
                listenersReady,
                launcherSettings: windowReadiness.has("launcher-settings"),
                launcherKeyboard: windowReadiness.has("launcher-keyboard"),
            }).catch((error: unknown) => console.error("无法报告窗口初始化状态：", error));
        }, 5_000);
        const registrations: Promise<void>[] = [];
        registrations.push(window.listen<{ requestId: string; reason: "exit" | "disable"; instance: string | null }>("app:prepare-tool-close", async ({ payload }) => {
            let allowed = false;
            try {
                allowed = payload.instance === instance && (!requiresGuard || toolCloseCoordinator.hasGuards()) && await toolCloseCoordinator.prepare(payload.reason);
                if (allowed) document.documentElement.inert = true;
            } catch (error) {
                console.error("工具关闭检测失败：", error);
            }
            await invoke("complete_tool_close_check", { requestId: payload.requestId, instance, allowed }).catch((error: unknown) => {
                document.documentElement.inert = false;
                console.error("无法响应工具关闭检测：", error);
            });
        }).then(track));
        registrations.push(window.listen("app:exit-check-started", () => {
            closingRef.current = true;
            if (nativeLabel === "main" || nativeLabel === "settings") document.documentElement.inert = true;
        }).then(track));
        if (!builtin?.window.handlesClose && (builtin || nativeLabel === "main" || nativeLabel === "settings")) {
            registrations.push(window.listen("app:request-tool-window-close", () => {
                if (!closingRef.current) {
                    if (requiresGuard && !toolCloseCoordinator.hasGuards()) {
                        console.error("工具尚未完成初始化，无法安全关闭。");
                        return;
                    }
                    const close = nativeLabel === "main" ? hideMainWindow : closeCurrentToolWindow;
                    void close().catch((error: unknown) => console.error("无法关闭窗口：", error));
                }
            }).then(track));
        }
        registrations.push(window.listen("app:exit-check-cancelled", () => { closingRef.current = false; document.documentElement.inert = false; }).then(track));
        void Promise.all(registrations).then(() => { listenersReady = true; signalReady(); }).catch((error: unknown) => {
            console.error("无法注册窗口生命周期监听器：", error);
        });
        return () => { active = false; globalThis.clearTimeout(diagnostic); unsubscribeGuard(); unsubscribeReadiness(); stops.forEach((stop) => stop()); document.documentElement.inert = false; };
    }, [builtin, nativeLabel]);

    const launchTool = useCallback(async (toolId: string) => {
        const tool = toolId.toLowerCase();
        if (closingRef.current || launcherSettingsError || appSettings.toolEnabled?.[findBuiltin(tool)?.id ?? tool] === false) return;
        try {
            await openToolWindow(tool);
            if (isTauri()) await hideMainWindow();
        } catch (reason) {
            reportIssue(`无法打开 ${toolId}：${String(reason)}`);
            if (isTauri()) await showMainWindow().catch(() => undefined);
        }
    }, [appSettings.toolEnabled, launcherSettingsError]);

    useEffect(() => {
        let active = true;
        void loadAppSettings()
            .then((settings) => {
                if (active) {
                    setAppSettings(settings);
                    useThemeStore.getState().setMode(settings.theme);
                    setLauncherSettingsError("");
                    setLauncherSettingsLoaded(true);
                }
            })
            .catch((error: unknown) => {
                if (active) {
                    setLauncherSettingsError(`读取应用设置失败：${String(error)}`);
                    setLauncherSettingsLoaded(true);
                    reportIssue(`读取应用设置失败：${String(error)}`);
                }
            });
        return () => {
            active = false;
        };
    }, []);

    useEffect(() => {
        if (nativeLabel !== "main" || !launcherSettingsLoaded) return;
        return windowReadiness.mark("launcher-settings");
    }, [nativeLabel, launcherSettingsLoaded]);

    useEffect(() => {
        if (!isTauri() || getCurrentWindow().label !== "main") return;
        const size =
            view === "settings"
                ? new LogicalSize(860, 590)
                : view === "showcase"
                  ? new LogicalSize(1040, 760)
                  : new LogicalSize(750, 464);
        void getCurrentWindow()
            .setSize(size)
            .catch(() => undefined);
        void getCurrentWindow()
            .setResizable(view === "settings")
            .catch(() => undefined);
    }, [view]);

    useEffect(() => {
        if (!isTauri()) return;
        let active = true;
        let unlisten: (() => void) | undefined;
        void listen<AppSettings>("app:settings-changed", (event) => {
            if (!active) return;
            setAppSettings(event.payload);
            useThemeStore.getState().setMode(event.payload.theme);
        }).then((stopListening) => {
            if (active) unlisten = stopListening;
            else stopListening();
        });
        return () => {
            active = false;
            unlisten?.();
        };
    }, []);

    useEffect(() => {
        if (!isTauri() || nativeLabel !== "settings") return;
        let active = true;
        let unlisten: (() => void) | undefined;
        void getCurrentWindow().onCloseRequested(() => {
            void emitTo("main", "app:settings-closed", undefined);
        }).then((stopListening) => {
            if (active) unlisten = stopListening;
            else stopListening();
        });
        return () => { active = false; unlisten?.(); };
    }, [nativeLabel]);

    useEffect(() => {
        if (view === "tool") return;
        let active = true;
        let unlistenNavigate: (() => void) | undefined;
        let unlistenStorageError: (() => void) | undefined;
        let unlistenOpenTool: (() => void) | undefined;
        let unlistenOpenSettings: (() => void) | undefined;

        if (isTauri()) {
            void listen<string>("app:navigate", (event) => {
                if (event.payload === "settings") setView("settings");
                if (event.payload === "launcher") setView("launcher");
            }).then((unlisten) => {
                if (active) unlistenNavigate = unlisten;
                else unlisten();
            });
            void listen<string>("app:storage-error", (event) => {
                if (nativeLabel === "main") reportIssue(`无法应用新的数据目录：${event.payload}`);
            }).then((unlisten) => {
                if (active) unlistenStorageError = unlisten;
                else unlisten();
            });
            if (getCurrentWindow().label === "main") {
                void listen("app:open-settings", () => {
                    void openSettingsWindow().catch((error: unknown) =>
                        {
                            reportIssue(`无法打开设置窗口：${String(error)}`);
                        },
                    );
                }).then((unlisten) => {
                    if (active) unlistenOpenSettings = unlisten;
                    else unlisten();
                });
                void listen<string>("app:open-tool", (event) => {
                    void launchTool(event.payload);
                }).then((unlisten) => {
                    if (active) unlistenOpenTool = unlisten;
                    else unlisten();
                });
            }
        }

        return () => {
            active = false;
            unlistenNavigate?.();
            unlistenStorageError?.();
            unlistenOpenTool?.();
            unlistenOpenSettings?.();
        };
    }, [launchTool, nativeLabel, view]);

    if (view === "tool") return <DemoToolWindow />;
    if (view === "builtin" && builtin) {
        const View = builtin.tool.View;
        return <TimeContextProvider>
            <Suspense fallback={<div className="tool-loading">正在加载工具…</div>}>
                <BuiltinContent><View view={builtin.view} /></BuiltinContent>
            </Suspense>
        </TimeContextProvider>;
    }
    if (view === "settings") {
        return (
            <TimeContextProvider><ReferenceSettingsPage
                settings={appSettings}
                onBack={() => {
                    if (nativeLabel === "settings") {
                        void closeCurrentToolWindow().catch((error: unknown) =>
                            reportIssue(`无法关闭设置窗口：${String(error)}`),
                        );
                    } else {
                        setView("launcher");
                    }
                }}
                onSettingsChanged={setAppSettings}
            /></TimeContextProvider>
        );
    }

    return (
        <>
          <Launcher
              settings={appSettings}
              settingsError={launcherSettingsError}
              onOpenSettings={() => {
                if (isTauri()) {
                    void openSettingsWindow().catch((error: unknown) =>
                        {
                            reportIssue(`无法打开设置窗口：${String(error)}`);
                        },
                    );
                } else {
                    setView("settings");
                }
            }}
              onSelectTool={launchTool}
          />
        </>
    );
}

function Launcher({
    settings,
    settingsError,
    onOpenSettings,
    onSelectTool,
}: {
    settings: AppSettings;
    settingsError: string;
    onOpenSettings: () => void;
    onSelectTool: (toolId: string) => void;
}) {
    const toolRows = (settingsError ? [] : orderedTools(settings.toolOrder ?? [])).filter((tool) => settings.toolEnabled?.[tool.id] !== false).map((tool) => ({
        ...tool,
        key: settings.toolKeys[tool.id] ?? tool.defaultKey,
    }));

    const startWindowDrag = useWindowDrag();

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey && !event.defaultPrevented) {
                const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(
                    "#launcher .titlebar button:not(:disabled), #launcher .tool-list .ju-button-launcher:not(:disabled)",
                ));
                const wrapIndex = launcherTabWrapIndex(buttons.length, buttons.indexOf(document.activeElement as HTMLButtonElement), event.shiftKey);
                if (wrapIndex !== null) {
                    event.preventDefault();
                    buttons[wrapIndex].focus({ preventScroll: true });
                    buttons[wrapIndex].scrollIntoView({ block: "nearest" });
                }
                return;
            }
            const rows = Array.from(
                document.querySelectorAll<HTMLButtonElement>(
                    ".tool-list .ju-button-launcher",
                ),
            );
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                if (rows.length === 0) return;
                const currentIndex = rows.indexOf(
                    document.activeElement as HTMLButtonElement,
                );
                const offset = event.key === "ArrowDown" ? 1 : -1;
                const nextIndex =
                    currentIndex < 0
                        ? 0
                        : (currentIndex + offset + rows.length) % rows.length;
                event.preventDefault();
                rows[nextIndex].focus({ preventScroll: true });
                rows[nextIndex].scrollIntoView({ block: "nearest" });
                return;
            }
            if (matchesShortcut(configDefault(appDeclarations, "hideLauncher", "string", "shortcut"), event) && isTauri()) {
                event.preventDefault();
                void hideMainWindow();
                return;
            }
            if (
                event.ctrlKey ||
                event.altKey ||
                event.metaKey ||
                event.shiftKey ||
                event.isComposing ||
                event.repeat
            )
                return;
            const target = event.target;
            if (
                target instanceof HTMLElement &&
                ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
            )
                return;
            const matching = toolCatalog.filter(({ id, defaultKey }) =>
                (settings.toolKeys[id] ?? defaultKey).toLocaleLowerCase() === event.key.toLocaleLowerCase(),
            );
            const tool = !settingsError && matching.length === 1 && settings.toolEnabled?.[matching[0].id] !== false
                ? matching[0].id : undefined;
            if (!tool) return;
            event.preventDefault();
            onSelectTool(tool);
        };
        window.addEventListener("keydown", handleKeyDown);
        const unmark = windowReadiness.mark("launcher-keyboard");
        return () => { unmark(); window.removeEventListener("keydown", handleKeyDown); };
    }, [onSelectTool, settings.toolKeys, settings.toolEnabled, settingsError]);

    return (
        <div className="launcher-stage">
            <main className="window main-window" id="launcher">
                <header
                    className="titlebar draggable-titlebar"
                    onMouseDown={startWindowDrag}
                >
                    <div className="brand">
                        <img className="app-brand-icon" src={jujuIcon} alt="" />
                        <span>JuJu</span>
                    </div>
                    <JuIconButton label="设置" onClick={onOpenSettings}>
                        <SettingsIcon size={19} strokeWidth={1.8} />
                    </JuIconButton>
                </header>
                {settingsError && <p role="alert" className="settings-error">{settingsError}。请检查日志后重试。</p>}
                <div
                    className={`tool-list${settings.compactLauncher ? " compact" : ""}`}
                >
                    {toolRows.map((tool) => (
                        <JuButton
                            key={tool.id}
                            variant="launcher"
                            onClick={() => onSelectTool(tool.id)}
                        >
                            <span
                                className={`launcher-tool-icon ${tool.iconClass}`}
                            >
                                {tool.icon}
                            </span>
                            <span className="launcher-tool-name">
                                {tool.title}
                            </span>
                            <span
                                className="key"
                                aria-label={`快捷键 ${tool.key}`}
                            >
                                {tool.key}
                            </span>
                        </JuButton>
                    ))}
                </div>
            </main>
        </div>
    );
}

export function LegacySettingsPage({
    onBack,
}: {
    onBack: () => void;
}) {
    const [settings, setSettings] = useState<AppSettings | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const setThemeMode = useThemeStore((state) => state.setMode);

    useEffect(() => {
        let active = true;
        void loadAppSettings()
            .then((value) => {
                if (!active) return;
                setSettings(value);
                setThemeMode(value.theme);
            })
            .catch((reason: unknown) => {
                if (active) setError(`无法读取设置：${String(reason)}`);
            });
        return () => {
            active = false;
        };
    }, [setThemeMode]);

    const update = <K extends keyof AppSettings>(
        key: K,
        value: AppSettings[K],
    ) => {
        setSettings((current) =>
            current ? { ...current, [key]: value } : current,
        );
    };

    const save = async () => {
        if (!settings) return;
        setSaving(true);
        setError("");
        try {
            const previous = await loadAppSettings();
            await saveAppSettings(settings, previous);
            setSettings(await loadAppSettings());
            setThemeMode(settings.theme);
        } catch (reason) {
            setError(`保存设置失败：${String(reason)}`);
        } finally {
            setSaving(false);
        }
    };

    const selectDataRoot = async () => {
        try {
            const selected = await chooseDataRoot();
            if (selected) update("dataRoot", selected);
            else if (!isTauri())
                setError("选择数据目录需要在 JuJu 桌面应用中操作。");
        } catch (reason) {
            setError(`选择数据目录失败：${String(reason)}`);
        }
    };

    return (
        <div className="product-shell">
            <header className="app-header">
                <a
                    className="brand"
                    href="#settings"
                    onClick={(event) => {
                        event.preventDefault();
                        onBack();
                    }}
                >
                    <span className="brand-mark" aria-hidden="true">
                        J
                    </span>
                    <span>设置</span>
                </a>
                <JuButton variant="outline" onClick={onBack}>
                    返回
                </JuButton>
            </header>
            <main className="settings-content">
                <p className="eyebrow">APPLICATION SETTINGS</p>
                <h1>应用设置</h1>
                {!settings ? (
                    <JuEmptyState title={error || "正在加载设置…"} />
                ) : (
                    <>
                        <section
                            className="settings-group"
                            aria-labelledby="general-settings-title"
                        >
                            <h2 id="general-settings-title">常用设置</h2>
                            <JuSwitch
                                label="登录 Windows 后自动启动"
                                checked={settings.startAtLogin}
                                onCheckedChange={(value) =>
                                    update("startAtLogin", value)
                                }
                            />
                            <JuSwitch
                                label="启动时最小化到托盘"
                                checked={settings.startMinimized}
                                onCheckedChange={(value) =>
                                    update("startMinimized", value)
                                }
                            />
                            <JuCheckbox
                                label="使用紧凑工具列表"
                                checked={settings.compactLauncher}
                                onCheckedChange={(value) =>
                                    update("compactLauncher", value)
                                }
                            />
                        </section>

                        <section
                            className="settings-group"
                            aria-labelledby="display-settings-title"
                        >
                            <h2 id="display-settings-title">显示设置</h2>
                            <JuSelect
                                label="应用主题"
                                value={settings.theme}
                                onValueChange={(value) => {
                                    const theme = value as AppSettings["theme"];
                                    update("theme", theme);
                                    setThemeMode(theme);
                                }}
                                options={[
                                    { value: "system", label: "跟随系统" },
                                    { value: "light", label: "浅色" },
                                    { value: "dark", label: "深色" },
                                ]}
                            />
                        </section>

                        <section
                            className="settings-group"
                            aria-labelledby="shortcut-settings-title"
                        >
                            <h2 id="shortcut-settings-title">快捷键</h2>
                            <JuInput
                                label="显示或隐藏 Launcher"
                                value="Ctrl + Alt + Space"
                                readOnly
                            />
                        </section>

                        <section
                            className="settings-group"
                            aria-labelledby="storage-settings-title"
                        >
                            <h2 id="storage-settings-title">存储设置</h2>
                            <div className="storage-picker-row">
                                <JuInput
                                    label="数据根目录（明文文件）"
                                    value={settings.dataRoot}
                                    readOnly
                                />
                                <JuButton
                                    variant="outline"
                                    onClick={() => void selectDataRoot()}
                                >
                                    选择目录
                                </JuButton>
                            </div>
                            <p className="muted-copy">
                                切换目录只更新 JuJu
                                使用的位置，不会复制旧目录数据。应用设置以 JSON
                                明文保存在用户配置目录。
                            </p>
                        </section>

                        {error && (
                            <p className="settings-error" role="alert">
                                {error}
                            </p>
                        )}
                        <div className="settings-actions">
                            <JuButton
                                onClick={() => void save()}
                                loading={saving}
                            >
                                保存设置
                            </JuButton>
                            <JuButton variant="outline" onClick={onBack}>
                                取消
                            </JuButton>
                        </div>
                    </>
                )}
            </main>
        </div>
    );
}

function DemoToolWindow() {
    const close = async () => {
        await closeCurrentToolWindow();
    };

    return (
        <div className="product-shell tool-window-shell">
            <header className="app-header">
                <a className="brand" href="#tool">
                    <span className="brand-mark" aria-hidden="true">
                        J
                    </span>
                    <span>工具窗口演示</span>
                </a>
                <JuButton variant="outline" onClick={() => void close()}>
                    关闭窗口
                </JuButton>
            </header>
            <main className="tool-window-content">
                <p className="eyebrow">WINDOW LIFECYCLE DEMO</p>
                <h1>这是一个独立工具窗口</h1>
                <p>关闭此窗口会销毁它；JuJu 主进程和托盘继续运行。</p>
                <JuStatusBar>
                    <span>窗口 label：demo-tool</span>
                    <span>关闭后可从 Launcher 重建</span>
                </JuStatusBar>
            </main>
        </div>
    );
}
