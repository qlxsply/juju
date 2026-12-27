import { open } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { invoke } from "./tauri/invoke";
import { getVersion } from "@tauri-apps/api/app";
export { openSettingsWindow, closeCurrentToolWindow } from "../sdk/windows/host";
import { launcherTools as builtins } from "../tools/metadata";
import packageJson from "../../package.json";
import appEntries from "../app/config-declarations.json" with { type: "json" };
import { resolveAppDefaults } from "../sdk/config/app-defaults.mjs";
import { configDefault } from "../sdk/config/defaults";
import { environment } from "./environment";


export interface AppSettings {
    configRevision?: string;
    shortcutsRevision?: string;
    startAtLogin: boolean;
    startMinimized: boolean;
    compactLauncher: boolean;
    autoHideLauncher: boolean;
    theme: "system" | "light" | "dark";
    dataRoot: string;
    pendingDataRoot: string | null;
    showToolNotifications: boolean;
    autoCheckUpdates: boolean;
    debugLogging: boolean;
    logLevel: "auto" | "info" | "debug" | "trace";
    developerMode: boolean;
    developerModeAcknowledged: boolean;
    logModules: string[];
    returnToLauncherOnToolClose: boolean;
    releaseMemoryOnWindowClose: boolean;
    resourceMode: "economy" | "balanced" | "performance";
    prewarmTools: boolean;
    launcherTimeoutMilliseconds: number;
    leaderShortcut: string;
    toolOrder: string[];
    toolEnabled: Record<string, boolean>;
    toolKeys: Record<string, string>;
    toolGlobalShortcuts: Record<string, string>;
}

export interface TimeContext {
    now: string;
    timeZone: string;
    locale: string;
}

export async function getTimeContext(): Promise<TimeContext> {
    if (!isTauri()) {
        throw new Error("浏览器模式必须由示例显式提供 TimeContext。");
    }
    return invoke<TimeContext>("get_time_context");
}

export async function openDataDirectory(path: string): Promise<void> {
    if (!isTauri()) throw new Error("浏览器模式无法打开本地目录。");
    await invoke("open_data_directory", { path });
}

export function toolDataDirectory(root: string, tool: string): string {
    return root ? `${root.replace(/[\\/]+$/, "")}\\tools\\${tool}` : "";
}

const declarations = resolveAppDefaults(appEntries, environment.development);
export const defaultAppSettings: AppSettings = {
    startAtLogin: configDefault(declarations, "startAtLogin", "boolean"),
    startMinimized: configDefault(declarations, "startMinimized", "boolean"),
    compactLauncher: configDefault(declarations, "compactLauncher", "boolean"),
    autoHideLauncher: configDefault(declarations, "autoHideLauncher", "boolean"),
    theme: configDefault(declarations, "theme", "string") as AppSettings["theme"],
    dataRoot: "",
    pendingDataRoot: null,
    showToolNotifications: configDefault(declarations, "showToolNotifications", "boolean"),
    autoCheckUpdates: configDefault(declarations, "autoCheckUpdates", "boolean"),
    debugLogging: configDefault(declarations, "debugLogging", "boolean"),
    logLevel: configDefault(declarations, "logLevel", "string") as AppSettings["logLevel"],
    developerMode: configDefault(declarations, "developerMode", "boolean"),
    developerModeAcknowledged: configDefault(declarations, "developerModeAcknowledged", "boolean"),
    logModules: configDefault(declarations, "logModules", "stringArray"),
    returnToLauncherOnToolClose: configDefault(declarations, "returnToLauncherOnToolClose", "boolean"),
    releaseMemoryOnWindowClose: configDefault(declarations, "releaseMemoryOnWindowClose", "boolean"),
    resourceMode: configDefault(declarations, "resourceMode", "string") as AppSettings["resourceMode"],
    prewarmTools: configDefault(declarations, "prewarmTools", "boolean"),
    launcherTimeoutMilliseconds: configDefault(declarations, "launcherTimeoutMilliseconds", "number"),
    leaderShortcut: configDefault(declarations, "leaderShortcut", "string", "shortcut"),
    toolOrder: configDefault(declarations, "toolOrder", "stringArray"),
    toolEnabled: {},
    toolKeys: Object.fromEntries(builtins.map(tool => [tool.id, tool.defaultKey])),
    toolGlobalShortcuts: Object.fromEntries(builtins.filter(tool => tool.settings || tool.shortcutSettings).map(tool => [tool.id, "None"])),
};

const SETTINGS_KEY = "juju-app-settings";

export async function loadAppSettings(): Promise<AppSettings> {
    if (isTauri()) {
        return invoke<AppSettings>("load_app_settings");
    }

    try {
        const saved = localStorage.getItem(SETTINGS_KEY);
        if (!saved) return defaultAppSettings;
        const stored = JSON.parse(saved);
        const settings = { ...defaultAppSettings, ...stored };
        if (!stored.resourceMode && typeof stored.releaseMemoryOnWindowClose === "boolean") {
            settings.resourceMode = stored.releaseMemoryOnWindowClose ? "economy" : "performance";
        }
        if (!environment.development && settings.developerModeAcknowledged !== true) settings.developerMode = false;
        return settings;
    } catch {
        return defaultAppSettings;
    }
}

interface SavedSettings {
    settings: AppSettings;
    unsyncedWindows: string[];
    reloadError: string | null;
}

export type SettingsCommitResult =
    | { status: "saved" }
    | { status: "partial"; windows: string[]; reloadError: string | null }
    | { status: "failed"; message: string };

export type CommitSettings = (next: AppSettings) => Promise<SettingsCommitResult>;

export async function saveAppSettings(settings: AppSettings, previous?: AppSettings): Promise<SavedSettings> {
    if (isTauri()) {
        if (!previous) throw new Error("缺少应用设置读取版本。");
        const changes: Record<string, unknown> = {};
        for (const { id, editable } of declarations) {
            if (!editable) continue;
            const key = id as keyof AppSettings;
            if (JSON.stringify(settings[key]) !== JSON.stringify(previous[key])) changes[id] = settings[key];
        }
        for (const key of ["toolKeys", "toolGlobalShortcuts"] as const) {
            const delta = Object.fromEntries(Object.entries(settings[key]).filter(([id, value]) => previous[key][id] !== value));
            if (Object.keys(delta).length) changes[key] = delta;
        }
        return invoke<SavedSettings>("save_app_settings", {
            changes, configRevision: settings.configRevision, shortcutsRevision: settings.shortcutsRevision,
        });
    } else {
        if (!environment.development && settings.developerMode && !settings.developerModeAcknowledged) {
            throw new Error("开启开发模式前请先确认风险。");
        }
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings, null, 2));
        return { settings, unsyncedWindows: [], reloadError: null };
    }
}

export async function loadSettingsPageSettings(): Promise<AppSettings> {
    return isTauri() ? invoke<AppSettings>("load_settings_page_settings") : loadAppSettings();
}

export async function setToolEnabled(id: string, enabled: boolean): Promise<AppSettings> {
    if (isTauri()) return invoke<AppSettings>("set_tool_enabled", { id, enabled });
    const settings = await loadAppSettings();
    const next = { ...settings, toolEnabled: { ...settings.toolEnabled, [id]: enabled } };
    await saveAppSettings(next);
    return next;
}

export async function chooseDataRoot(): Promise<string | null> {
    if (!isTauri()) return null;
    const selected = await open({
        directory: true,
        multiple: false,
        title: "选择 JuJu 数据目录",
    });
    return typeof selected === "string" ? selected : null;
}

export async function setPendingDataRoot(pending: string | null): Promise<void> {
    if (isTauri()) return invoke("set_pending_data_root", { pending });
    const settings = { ...await loadAppSettings(), pendingDataRoot: pending };
    await saveAppSettings(settings);
}

export async function restartForDataRoot(): Promise<boolean> {
    if (!isTauri()) throw new Error("浏览器模式无法重启应用。");
    return invoke<boolean>("restart_for_data_root");
}

export async function hideMainWindow(): Promise<void> {
    if (isTauri()) await invoke("hide_main_window", { instance: new URLSearchParams(window.location.search).get("instance") });
}

export async function showMainWindow(): Promise<void> {
    if (isTauri()) await invoke("show_main_window");
}

export async function openToolWindow(
    toolId: string,
): Promise<void> {
    if (isTauri()) {
        await invoke("open_registered_tool_window", { id: toolId });
    } else {
        window.open(
            `/?tool=${encodeURIComponent(toolId)}`,
            `juju-${toolId}`,
            "width=900,height=680",
        );
    }
}

export async function openLogDirectory(): Promise<void> {
    if (!isTauri()) throw new Error("当前环境无法打开日志目录。");
    await invoke("open_log_directory");
}

export async function getLogDirectory(): Promise<string> {
    return isTauri() ? invoke<string>("log_directory_path") : "";
}

export async function getAppVersion(): Promise<string> {
    return isTauri() ? getVersion() : packageJson.version;
}

export async function notifyIssue(message: string): Promise<void> {
    if (isTauri()) await invoke("notify_issue", { message });
    else console.error(message);
}

export interface UpdateStatus {
    checking: boolean;
    checked: boolean;
    version: string | null;
    latestVersion: string | null;
}

export async function getUpdateStatus(): Promise<UpdateStatus> {
    return isTauri() ? invoke<UpdateStatus>("get_update_status") : { checking: false, checked: false, version: null, latestVersion: null };
}

export async function checkForUpdates(): Promise<{ version: string } | null> {
    if (!isTauri()) throw new Error("请在桌面应用中检查更新。");
    return invoke<{ version: string } | null>("check_for_updates");
}

export async function installUpdate(version: string): Promise<void> {
    if (!isTauri()) throw new Error("请在桌面应用中安装更新。");
    await invoke("install_update", { version });
}

export { isTauri };
