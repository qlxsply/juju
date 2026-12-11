export const defaultShortcuts = {
    Save: "Alt+S", Format: "Alt+F", FoldAll: "Alt+Q", UnfoldAll: "Alt+W",
    New: "Alt+A", UnfoldLevel: "Alt+E", CopyText: "Ctrl+C",
    CopyMinified: "Ctrl+Shift+C", CopyFile: "Ctrl+Alt+Shift+C",
    EnterDiff: "Alt+D", ExitDiff: "Escape", Rename: "Alt+R", Delete: "Delete",
};
export type JsonCommand = keyof typeof defaultShortcuts;

export interface JsonSettings {
    autosaveDelayMilliseconds: number;
    indentSize: number;
    openMaximized: boolean;
    shortcuts: Record<JsonCommand, string>;
}

export const defaults: JsonSettings = {
    autosaveDelayMilliseconds: 800,
    indentSize: 2,
    openMaximized: false,
    shortcuts: defaultShortcuts,
};

const common = ["Save", "Format", "FoldAll", "UnfoldAll", "New", "UnfoldLevel", "CopyMinified", "CopyFile", "EnterDiff"] as const;
const shortcutContexts: readonly (readonly JsonCommand[])[] = [[...common, "CopyText"], [...common, "Rename", "Delete"], ["ExitDiff"]];
const reserved = new Set(["alt+f4", "ctrl+alt+delete", "ctrl+alt+space", "ctrl+alt+shift+space"]);
const canonical = (key: string) => key.replace(/\s/g, "").toLowerCase();

export function shortcutError(command: JsonCommand, candidate: string, shortcuts: JsonSettings["shortcuts"]): string | null {
    const key = canonical(candidate);
    if (!key) return "快捷键不能为空。";
    if (key === "none") return null;
    if (reserved.has(key)) return "快捷键不能使用系统或启动器保留组合键。";
    if (command !== "ExitDiff" && ["f5", "escape", "esc"].includes(key)) return "F5 和 Esc 已由工具保留。";
    if (shortcutContexts.some(context => context.includes(command)
        && context.some(other => other !== command && canonical(shortcuts[other]) === key))) {
        return "同一生效上下文中的快捷键不能重复。";
    }
    return null;
}

export function normalizeJsonSettings(value: unknown): JsonSettings {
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
    for (const command of Object.keys(defaultShortcuts) as JsonCommand[]) {
        const error = shortcutError(command, result.shortcuts[command], result.shortcuts);
        if (error) throw new Error(error);
    }
    return result;
}
