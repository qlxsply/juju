/**
 * Build-time validation of declarative configuration metadata.
 * This module does not read runtime configuration or execute user files.
 */
const identifier = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const scopes = new Set(["global", "launcher", "window"]);
const modifiers = new Map([
    ["ctrl", "ctrl"], ["control", "ctrl"], ["alt", "alt"], ["option", "alt"], ["shift", "shift"],
    ["win", "super"], ["super", "super"], ["meta", "super"], ["cmd", "super"], ["command", "super"],
]);
const namedKeys = new Set(["space", "escape", "esc", "delete", "backspace", "enter", "tab",
    "arrowup", "arrowdown", "arrowleft", "arrowright", "up", "down", "left", "right",
    "home", "end", "pageup", "pagedown", "insert", "pause", "pausebreak", "capslock", "numlock", "scrolllock",
    "printscreen", "backquote", "backslash", "bracketleft", "bracketright", "comma", "equal",
    "minus", "period", "quote", "semicolon", "slash"]);
const stringFormats = {
    unsignedInteger: value => /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)),
    optionalClockTime: value => value === "" || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value),
};

function validShortcut(value) {
    const parts = value.split("+").map(part => part.trim().toLowerCase());
    if (parts.some(part => !part)) return false;
    const key = parts.pop();
    if (!parts.length && (key === "escape" || key === "esc")) return false;
    const normalized = parts.map(part => modifiers.get(part));
    return normalized.every(Boolean)
        && new Set(normalized).size === normalized.length
        && (/^(?:key[a-z]|digit[0-9]|f(?:[1-9]|1\d|2[0-4])|[a-z0-9])$/.test(key)
            || namedKeys.has(key) || (key.length === 1 && "`\\[],=-.';/".includes(key)));
}

export function validateConfigDeclarations(declarations, owner) {
    if (!Array.isArray(declarations)) throw new Error(`${owner}: declarations must be an array`);
    const ids = new Set();
    for (const entry of declarations) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)
            || typeof entry.id !== "string" || !identifier.test(entry.id)
            || typeof entry.name !== "string" || !entry.name.trim()
            || !["config", "shortcut"].includes(entry.kind)
            || typeof entry.editable !== "boolean"
            || !Object.hasOwn(entry, "default")) {
            throw new Error(`${owner}: invalid declaration`);
        }
        const key = `${entry.kind}:${entry.id}`;
        if (ids.has(key)) throw new Error(`${owner}: duplicate declaration ${key}`);
        ids.add(key);
        if (entry.kind === "shortcut") {
            if (!scopes.has(entry.scope) || typeof entry.default !== "string" || !entry.default.trim()
                || (entry.contexts !== undefined && (!Array.isArray(entry.contexts)
                    || new Set(entry.contexts).size !== entry.contexts.length
                    || entry.contexts.some(context => typeof context !== "string" || !identifier.test(context))))
                || (entry.allowNone !== undefined && typeof entry.allowNone !== "boolean")
                || (entry.scope === "launcher" && entry.editable && !/^[A-Za-z0-9]$/.test(entry.default))
                || (entry.scope === "window" && !entry.contexts?.length)
                || (entry.default.toLowerCase() === "none" && entry.allowNone !== true)
                || (entry.default.toLowerCase() !== "none" && !validShortcut(entry.default))) {
                throw new Error(`${owner}: invalid shortcut ${entry.id}`);
            }
            continue;
        }
        const value = entry.default;
        switch (entry.valueType) {
            case "boolean":
                if (typeof value !== "boolean") throw new Error(`${owner}: invalid boolean ${entry.id}`);
                break;
            case "string":
                if (typeof value !== "string") throw new Error(`${owner}: invalid string ${entry.id}`);
                if (entry.format !== undefined && (!Object.hasOwn(stringFormats, entry.format)
                    || !stringFormats[entry.format](value) || entry.choices !== undefined)) {
                    throw new Error(`${owner}: invalid string format ${entry.id}`);
                }
                if (entry.choices !== undefined && (!Array.isArray(entry.choices)
                    || entry.choices.length === 0 || entry.choices.some(choice => typeof choice !== "string")
                    || !entry.choices.includes(value))) throw new Error(`${owner}: invalid choices ${entry.id}`);
                break;
            case "integer":
                if (!Number.isSafeInteger(value)
                    || (entry.min !== undefined && (!Number.isSafeInteger(entry.min) || value < entry.min))
                    || (entry.max !== undefined && (!Number.isSafeInteger(entry.max) || value > entry.max))
                    || (entry.min !== undefined && entry.max !== undefined && entry.min > entry.max)) {
                    throw new Error(`${owner}: invalid integer ${entry.id}`);
                }
                break;
            case "stringArray":
                if (!Array.isArray(value) || value.some(item => typeof item !== "string")) {
                    throw new Error(`${owner}: invalid string array ${entry.id}`);
                }
                break;
            default:
                throw new Error(`${owner}: unsupported value type ${entry.id}`);
        }
    }
    return declarations;
}

/**
 * Transitional projection of existing manifest-owned shortcuts into the
 * common declaration format. Values remain sourced from the tool manifest;
 * no second copy of their defaults is introduced.
 */
export function deriveToolConfigDeclarations(spec, toolEntries = []) {
    const common = [
        { id: "toolEnabled", name: "启用工具", kind: "config", valueType: "boolean", editable: true, default: true },
        { id: "launcherKey", name: "主界面快捷键", kind: "shortcut", scope: "launcher", editable: true, default: spec.defaultKey },
    ];
    if (spec.settings || spec.shortcutSettings) {
        common.push({ id: "globalShortcut", name: "全局快捷键", kind: "shortcut", scope: "global",
            editable: true, default: "None", allowNone: true });
    }
    const shortcuts = [];
    for (const source of spec.shortcutSources ?? []) {
        const readonly = source.readOnly ?? [];
        if (!Array.isArray(readonly) || readonly.some(id => !Object.hasOwn(source.defaults, id))) {
            throw new Error(`${spec.id}: invalid read-only shortcut`);
        }
        for (const [id, value] of Object.entries(source.defaults)) {
            const name = source.labels?.[id];
            const contexts = source.contexts?.[id];
            if (typeof name !== "string" || !name.trim() || !Array.isArray(contexts) || contexts.length === 0) {
                throw new Error(`${spec.id}: missing shortcut metadata ${id}`);
            }
            shortcuts.push({ id, name, kind: "shortcut", scope: "window",
                contexts, editable: !readonly.includes(id), default: value });
        }
        for (const [value, fixed] of Object.entries(source.fixedDeclarations ?? {})) {
            if (!fixed || !Array.isArray(fixed.contexts) || fixed.contexts.length === 0) {
                throw new Error(`${spec.id}: missing fixed shortcut metadata ${value}`);
            }
            const { id, name, contexts } = fixed;
            shortcuts.push({ id, name, contexts, kind: "shortcut", scope: "window", editable: false, default: value });
        }
    }
    const entries = validateConfigDeclarations([...common, ...toolEntries, ...shortcuts], spec.id);
    const contexts = new Set();
    for (const window of Object.keys(spec.shortcutContexts ?? {})) {
        if (!Object.hasOwn(spec.windows ?? {}, window)) throw new Error(`${spec.id}: unknown shortcut window ${window}`);
    }
    for (const window of Object.keys(spec.windows ?? {})) {
        const declared = spec.shortcutContexts?.[window] ?? [window];
        if (!Array.isArray(declared) || !declared.length) throw new Error(`${spec.id}: invalid shortcut contexts for ${window}`);
        for (const context of declared) {
            if (typeof context !== "string" || !identifier.test(context) || contexts.has(context)) {
                throw new Error(`${spec.id}: invalid or repeated shortcut context ${context}`);
            }
            contexts.add(context);
        }
    }
    for (const entry of entries) {
        if (entry.scope === "window" && entry.contexts.some(context => !contexts.has(context))) {
            throw new Error(`${spec.id}: unknown shortcut context for ${entry.id}`);
        }
    }
    return entries;
}
