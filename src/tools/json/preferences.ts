import { canonicalShortcut, findShortcutConflicts, isReservedShortcut } from "../../sdk/config/shortcuts.ts";
import manifest from "./manifest.json" with { type: "json" };
import declarations from "./config-declarations.json" with { type: "json" };
import { configDefault } from "../../sdk/config/defaults.ts";

const shortcutSource = manifest.shortcutSources[0];
const shortcutDefaults = shortcutSource.defaults;
export const shortcutLabels = shortcutSource.labels;
export const fixedShortcuts = Object.entries(shortcutSource.fixedDeclarations)
    .map(([value, entry]) => ({ value, ...entry }));
export const refreshShortcut = fixedShortcuts.find(entry => entry.id === "fixedRefresh")!;
export const defaultShortcuts = {
    ...shortcutDefaults,
};
export type JsonCommand = keyof typeof defaultShortcuts;
export const commandsFor = (context: string) => (Object.keys(defaultShortcuts) as JsonCommand[])
    .filter(id => shortcutSource.contexts[id].includes(context));

export interface JsonSettings {
    autosaveDelayMilliseconds: number;
    indentSize: number;
    openMaximized: boolean;
    shortcuts: Record<JsonCommand, string>;
}

export const defaults: JsonSettings = {
    autosaveDelayMilliseconds: configDefault(declarations, "autosaveDelayMilliseconds", "number"),
    indentSize: configDefault(declarations, "indentSize", "number"),
    openMaximized: configDefault(declarations, "openMaximized", "boolean"),
    shortcuts: defaultShortcuts,
};

export function jsonShortcutConflicts(shortcuts: JsonSettings["shortcuts"], context?: string) {
    const entries = [
        ...Object.entries(shortcuts).map(([id, value]) => ({
            id, owner: manifest.id, label: shortcutLabels[id as JsonCommand], value, scope: "window" as const,
            contexts: shortcutSource.contexts[id as JsonCommand],
        })),
        ...fixedShortcuts.map(({ id, value, name, contexts }) => ({
            id, owner: manifest.id, label: name, value, scope: "window" as const, contexts,
        })),
    ];
    return findShortcutConflicts(context ? entries.filter(entry => entry.contexts.includes(context)) : entries);
}
const reserved = new Set(["Alt+F4", "Ctrl+Alt+Delete"].map(canonicalShortcut));

export function shortcutError(command: JsonCommand, candidate: string, shortcuts: JsonSettings["shortcuts"], checkCollisions = true): string | null {
    if (!candidate.trim()) return "快捷键不能为空。";
    if (isReservedShortcut(candidate) || reserved.has(canonicalShortcut(candidate))) return "快捷键不能使用系统保留组合键。";
    if (checkCollisions && jsonShortcutConflicts({ ...shortcuts, [command]: candidate }).has(command)) {
        return "同一生效上下文中的快捷键不能重复。";
    }
    return null;
}

export function normalizeJsonSettings(value: unknown, fromUnifiedConfig = false): JsonSettings {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON 工具设置必须是对象。");
    const input = value as Partial<JsonSettings>;
    const result = { ...defaults, shortcuts: { ...defaultShortcuts } };
    for (const [field, min, max] of [["indentSize", 1, 8], ["autosaveDelayMilliseconds", 100, 10_000]] as const) {
        if (!Object.hasOwn(input, field)) continue;
        const value = input[field];
        if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
            throw new Error(`${field} 必须在 ${min} 到 ${max} 之间。`);
        }
        result[field] = value;
    }
    if (Object.hasOwn(input, "openMaximized")) {
        if (typeof input.openMaximized !== "boolean") throw new Error("默认最大化设置无效。");
        result.openMaximized = input.openMaximized;
    }
    if (Object.hasOwn(input, "shortcuts")) {
        const shortcuts = input.shortcuts;
        if (!shortcuts || typeof shortcuts !== "object" || Array.isArray(shortcuts)) throw new Error("JSON 快捷键设置无效。");
        for (const command of Object.keys(defaultShortcuts) as JsonCommand[]) {
            if (!Object.hasOwn(shortcuts, command)) continue;
            if (typeof shortcuts[command] !== "string") throw new Error(`快捷键 ${command} 无效。`);
            result.shortcuts[command] = shortcuts[command];
        }
    }
    for (const command of fromUnifiedConfig ? [] : Object.keys(defaultShortcuts) as JsonCommand[]) {
        const error = shortcutError(command, result.shortcuts[command], result.shortcuts, false);
        if (error) throw new Error(error);
    }
    return result;
}
