import { lazy, type ComponentType } from "react";
import type { ToolSettingsProps } from "../sdk/config/settings";
import type { ConfigDeclaration } from "../sdk/config/types";

export interface BuiltinWindow {
    title: string;
    width: number;
    height: number;
    minWidth?: number;
    minHeight?: number;
    decorations?: false;
    temporary?: boolean;
    prewarm?: boolean;
    evictable?: boolean;
    cascade?: boolean;
    fitHeight?: boolean;
    returnToLauncher?: boolean;
    maximizeOnFirstOpen?: string;
    resizable?: boolean;
    keyed?: boolean;
    restoreDefaultSize?: boolean;
    capabilities?: ("custom-resize" | "minimize")[];
    ready?: string[];
    handlesClose?: boolean;
}

export interface BuiltinManifest {
    id: string;
    title: string;
    defaultKey: string;
    order: number;
    icon: string;
    iconClass?: string;
    aliases?: string[];
    shortcutSettings?: boolean;
    settings?: boolean;
    background?: string;
    backgroundStart?: "startup" | "onDemand";
    windows: Record<string, BuiltinWindow>;
}

const declarations = import.meta.glob<BuiltinManifest>("./*/manifest.json", { eager: true, import: "default" });
const configDeclarations = import.meta.glob<ConfigDeclaration[]>("./*/config-declarations.json", { eager: true, import: "default" });
const entries = import.meta.glob<{ default: ComponentType<{ view: string }> }>("./*/ui.tsx");
const settingsEntries = import.meta.glob<{ default: ComponentType<ToolSettingsProps> }>("./*/settings.tsx");
const settingsData = import.meta.glob<{ settingsCache: { refresh: () => Promise<void> } }>("./*/settings-data.ts");
const icons = import.meta.glob<string>("/src/{assets/icons,tools}/**/*.{png,svg,ico}", {
    eager: true, query: "?url", import: "default",
});

export const builtins = Object.values(declarations).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map(manifest => {
    const entry = entries[`./${manifest.id}/ui.tsx`];
    if (!entry) throw new Error(`工具 ${manifest.id} 没有界面入口`);
    const iconPath = new URL(manifest.icon, `https://builtin.invalid/src/tools/${manifest.id}/`).pathname;
    const settings = manifest.settings ? settingsEntries[`./${manifest.id}/settings.tsx`] : undefined;
    const data = settings && settingsData[`./${manifest.id}/settings-data.ts`];
    let resolvedSettings: ComponentType<ToolSettingsProps> | undefined;
    const loadSettings = settings && (() => Promise.all([
        settings().then(module => { resolvedSettings = module.default; }),
        data ? data().then(module => module.settingsCache.refresh()) : Promise.resolve(),
    ]).then(() => undefined));
    const config = configDeclarations[`./${manifest.id}/config-declarations.json`] ?? [];
    return { ...manifest, config, iconPath, icon: icons[iconPath], loadView: entry, Settings: settings && lazy(settings),
        loadSettings, resolvedSettings: () => resolvedSettings };
});

export function builtinRoute(search: string) {
    const query = new URLSearchParams(search);
    const tool = findBuiltin(query.get("builtin") ?? query.get("tool"));
    const view = query.get("view") ?? "main";
    if (!tool || !Object.hasOwn(tool.windows, view)) return null;
    return { tool, view, window: tool.windows[view] };
}

export function findBuiltin(id: string | null) {
    return id === null ? undefined : builtins.find(entry => entry.id === id || entry.aliases?.includes(id));
}
