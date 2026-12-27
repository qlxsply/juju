import { clsx } from "clsx";
import styles from "./launcher.module.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "../services/tauri/invoke";
import { jujuIcon } from "../services/environment";
import { orderedTools, toolCatalog } from "../tools/catalog";
import type { builtinRoute } from "../tools/builtins";
import { launcherTools } from "../tools/metadata";
import { launcherTabWrapIndex } from "../tools/launcher-focus.mjs";
import { toolCloseCoordinator } from "../sdk/windows/tool-close";
import { windowReadiness } from "../sdk/windows/window-readiness";
import { JuActionIcon } from "../components/ju/JuActionIcon";
import { JuButton } from "../components/ju/JuButton";
import { JuIconButton } from "../components/ju/JuIconButton";
import { JuLoading } from "../components/ju/JuLoading";
import { JuScrollArea } from "../components/ju/JuScrollArea";
import { setWindowPhase } from "../sdk/windows/lifecycle";
import { hasPendingOperation } from "../sdk/operation";
import { useThemeStore } from "../design-system/theme-store";
import { WindowTitleBar } from "../components/shell/WindowFrame";
import { useEscapeManager } from "../hooks/useEscapeManager";
import {
    notifyIssue,
    isTauri,
    hideMainWindow,
    loadAppSettings,
    closeCurrentToolWindow,
    openToolWindow,
    openSettingsWindow,
    showMainWindow,
    type AppSettings,
    defaultAppSettings,
} from "../services/desktop";

const entryMs = Math.round(performance.now());

function reportIssue(message: string) {
    void notifyIssue(message).catch((error: unknown) => console.error(message, error));
}

function useWindowSession(builtin: ReturnType<typeof builtinRoute> = null) {
    const nativeLabel = isTauri() ? getCurrentWindow().label : "";
    const closingRef = useRef(false);
    const requestClose = useCallback(async () => {
        if (closingRef.current) return;
        if (isTauri()) {
            if (nativeLabel === "main") await hideMainWindow();
            else await getCurrentWindow().close();
        } else if (builtin) await closeCurrentToolWindow();
        else if (location.pathname === "/settings.html" || new URLSearchParams(location.search).get("window") === "settings") location.assign("/");
    }, [nativeLabel, builtin]);
    useEscapeManager(requestClose);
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
            const mark = performance.getEntriesByName("tool-module")[0];
            const frontend = { entryMs, moduleMs: mark instanceof PerformanceMark ? mark.detail : undefined, readyMs: Math.round(performance.now()) };
            void invoke("complete_window_ready", { instance, frontend }).catch((error: unknown) => {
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
        if (builtin || nativeLabel === "settings") {
            const reopened = builtin ? "app:tool-window-reopened" : "app:settings-reopened";
            registrations.push(window.listen<string>(reopened, ({ payload }) => {
                if (active && instance && payload === instance) setWindowPhase("active");
            }).then(track));
            registrations.push(window.listen<string>("app:tool-window-hidden", ({ payload }) => {
                if (active && instance && payload === instance) setWindowPhase("hidden");
            }).then(track));
        }
        registrations.push(window.listen<{ requestId: string; reason: "exit" | "disable" | "evict"; instance: string | null }>("app:prepare-tool-close", async ({ payload }) => {
            let allowed = false;
            try {
                const reclaim = payload.reason === "evict";
                allowed = payload.instance === instance && (!requiresGuard || toolCloseCoordinator.hasGuards())
                    && (!reclaim || (builtin?.window.evictable === true && !hasPendingOperation()))
                    && await toolCloseCoordinator.prepare(payload.reason);
                if (allowed && !reclaim) document.documentElement.inert = true;
            } catch (error) {
                console.error("工具关闭检测失败：", error);
            }
            await invoke("complete_tool_close_check", { requestId: payload.requestId, instance, allowed }).catch((error: unknown) => {
                if (payload.reason !== "evict") document.documentElement.inert = false;
                console.error("无法响应工具关闭检测：", error);
            });
        }).then(track));
        registrations.push(window.listen("app:exit-check-started", () => {
            closingRef.current = true;
            if (nativeLabel === "main" || nativeLabel === "settings") document.documentElement.inert = true;
        }).then(track));
        let closePending = false;
        if (!builtin?.window.handlesClose && (builtin || nativeLabel === "main" || nativeLabel === "settings")) {
            registrations.push(window.listen("app:request-tool-window-close", () => {
                if (!closingRef.current && !closePending) {
                    if (requiresGuard && !toolCloseCoordinator.hasGuards()) {
                        console.error("工具尚未完成初始化，无法安全关闭。");
                        return;
                    }
                    const close = nativeLabel === "main" ? hideMainWindow : closeCurrentToolWindow;
                    closePending = true;
                    void close().catch((error: unknown) => console.error("无法关闭窗口：", error))
                        .finally(() => { closePending = false; });
                }
            }).then(track));
        }
        registrations.push(window.listen("app:exit-check-cancelled", () => { closingRef.current = false; document.documentElement.inert = false; }).then(track));
        void Promise.all(registrations).then(() => { listenersReady = true; signalReady(); }).catch((error: unknown) => {
            console.error("无法注册窗口生命周期监听器：", error);
        });
        return () => { active = false; globalThis.clearTimeout(diagnostic); unsubscribeGuard(); unsubscribeReadiness(); stops.forEach((stop) => stop()); document.documentElement.inert = false; };
    }, [builtin, nativeLabel]);

    useEffect(() => {
        let active = true;
        if (nativeLabel === "settings") return;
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
    }, [nativeLabel]);

    useEffect(() => {
        if (nativeLabel === "settings") useThemeStore.getState().setMode(appSettings.theme);
    }, [nativeLabel, appSettings.theme]);

    useEffect(() => {
        if (nativeLabel !== "main" || !launcherSettingsLoaded) return;
        return windowReadiness.mark("launcher-settings");
    }, [nativeLabel, launcherSettingsLoaded]);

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

    return { nativeLabel, appSettings, setAppSettings, launcherSettingsError, closingRef, requestClose };
}

export function WindowSession({ builtin, children }: {
    builtin?: ReturnType<typeof builtinRoute>;
    children: (session: ReturnType<typeof useWindowSession>) => React.ReactNode;
}) {
    return children(useWindowSession(builtin));
}

export function App() {
    const { nativeLabel, appSettings, launcherSettingsError, closingRef } = useWindowSession();
    const pendingTools = useRef(new Set<string>());
    const [launching, setLaunching] = useState<ReadonlySet<string>>(() => new Set());
    const launchTool = useCallback(async (toolId: string) => {
        const id = toolId.toLowerCase();
        const tool = launcherTools.find(entry => entry.id === id || entry.aliases?.includes(id))?.id;
        if (!tool || closingRef.current || launcherSettingsError || appSettings.toolEnabled?.[tool] === false || pendingTools.current.has(tool)) return;
        pendingTools.current.add(tool);
        setLaunching(new Set(pendingTools.current));
        try {
            await openToolWindow(tool);
            if (isTauri()) await hideMainWindow();
        } catch (reason) {
            reportIssue(`无法打开 ${toolId}：${String(reason)}`);
            if (isTauri()) await showMainWindow().catch(() => undefined);
        } finally {
            pendingTools.current.delete(tool);
            setLaunching(new Set(pendingTools.current));
        }
    }, [appSettings.toolEnabled, closingRef, launcherSettingsError]);

    useEffect(() => {
        let active = true;
        let unlistenStorageError: (() => void) | undefined;
        let unlistenOpenTool: (() => void) | undefined;
        let unlistenOpenSettings: (() => void) | undefined;

        if (isTauri()) {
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
            unlistenStorageError?.();
            unlistenOpenTool?.();
            unlistenOpenSettings?.();
        };
    }, [launchTool, nativeLabel]);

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
                    location.assign("/settings.html?window=settings");
                }
            }}
              onSelectTool={launchTool}
              launching={launching}
          />
        </>
    );
}

function Launcher({
    launching,
    settings,
    settingsError,
    onOpenSettings,
    onSelectTool,
}: {
    launching: ReadonlySet<string>;
    settings: AppSettings;
    settingsError: string;
    onOpenSettings: () => void;
    onSelectTool: (toolId: string) => void;
}) {
    const toolRows = (settingsError ? [] : orderedTools(settings.toolOrder ?? [])).filter((tool) => settings.toolEnabled?.[tool.id] !== false).map((tool) => ({
        ...tool,
        key: settings.toolKeys[tool.id] ?? tool.defaultKey,
    }));

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey && !event.defaultPrevented) {
                const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(
                    "#launcher header button:not(:disabled), #launcher button[data-launch-tool]:not(:disabled)",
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
                    "#launcher button[data-launch-tool]",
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
        <div className={styles.launcherStage}>
            <main className={clsx(styles.window, styles.mainWindow)} id="launcher">
                <WindowTitleBar title="JuJu" icon={jujuIcon}>
                    <JuIconButton label="设置" onClick={onOpenSettings}>
                        <JuActionIcon name="settings" />
                    </JuIconButton>
                </WindowTitleBar>
                {settingsError && <p role="alert" className="ju-error">{settingsError}。请检查日志后重试。</p>}
                <JuScrollArea
                    className={clsx(styles.toolList, settings.compactLauncher && styles.compact)}
                >
                    {toolRows.map((tool) => (
                        <JuButton
                            key={tool.id}
                            data-launch-tool={tool.id}
                            aria-disabled={launching.has(tool.id) || undefined}
                            variant="launcher"
                            onClick={() => onSelectTool(tool.id)}
                        >
                            <span
                                className={clsx(styles.launcherToolIcon, tool.iconClass)}
                            >
                                {tool.icon}
                            </span>
                            <span className={styles.launcherToolName}>
                                {tool.title}
                            </span>
                            {launching.has(tool.id) ? <JuLoading label="正在启动" /> : <span
                                className={styles.key}
                                aria-label={`快捷键 ${tool.key}`}
                            >
                                {tool.key}
                            </span>}
                        </JuButton>
                    ))}
                </JuScrollArea>
            </main>
        </div>
    );
}
