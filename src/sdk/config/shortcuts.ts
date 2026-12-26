export interface ShortcutDeclaration {
    id: string;
    owner: string;
    label: string;
    value: string;
    scope: "global" | "window";
    contexts?: readonly string[];
}

export interface ShortcutConflict {
    other: string;
    disables: boolean;
}

export function isReservedShortcut(value: string) {
    const key = canonicalShortcut(value);
    return key === "escape" || key === "f12";
}

export function canonicalShortcut(value: string): string {
    const parts = value.trim().toLowerCase().split("+").map(part => {
        const key = part.trim();
        if (key === "control") return "ctrl";
        if (key === "option") return "alt";
        if (key === "win" || key === "meta" || key === "cmd" || key === "command") return "super";
        if (key === "esc") return "escape";
        if (["up", "down", "left", "right"].includes(key)) return `arrow${key}`;
        if (/^key[a-z]$/.test(key)) return key.at(-1)!;
        if (/^digit[0-9]$/.test(key)) return key.at(-1)!;
        const punctuation: Record<string, string> = {
            backquote: "`", backslash: "\\", bracketleft: "[", bracketright: "]", comma: ",",
            equal: "=", minus: "-", period: ".", quote: "'", semicolon: ";", slash: "/",
        };
        if (Object.hasOwn(punctuation, key)) return punctuation[key];
        return key;
    });
    if (parts.length === 1 && (!parts[0] || parts[0] === "none")) return "";
    return parts.sort().join("+");
}

export function matchesShortcut(value: string, event: Pick<KeyboardEvent,
    "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "isComposing" | "getModifierState">): boolean {
    if (event.isComposing || event.getModifierState?.("AltGraph")) return false;
    const key = canonicalShortcut(value);
    return !!key && !isReservedShortcut(key) && key === canonicalShortcut([
        event.ctrlKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.metaKey ? "Super" : "",
        event.shiftKey ? "Shift" : "", event.key === " " ? "Space" : event.key,
    ].filter(Boolean).join("+"));
}

function windowContextsOverlap(left: ShortcutDeclaration, right: ShortcutDeclaration): boolean {
    if (left.owner !== right.owner) return false;
    if (!left.contexts?.length || !right.contexts?.length) return true;
    return left.contexts.some(context => right.contexts?.includes(context));
}

export function findShortcutConflicts(entries: readonly ShortcutDeclaration[]): Map<string, ShortcutConflict[]> {
    const result = new Map<string, ShortcutConflict[]>();
    const recordConflict = (shortcut: ShortcutDeclaration, other: ShortcutDeclaration) => {
        const conflicts = result.get(shortcut.id) ?? [];
        const disables = shortcut.scope === "global" || other.scope === "window";
        conflicts.push({ other: other.id, disables });
        result.set(shortcut.id, conflicts);
    };
    for (let index = 0; index < entries.length; index++) {
        const left = entries[index]!;
        const key = canonicalShortcut(left.value);
        if (!key) continue;
        if (isReservedShortcut(key)) {
            result.set(left.id, [{ other: "应用保留键", disables: true }]);
            continue;
        }
        for (const right of entries.slice(index + 1)) {
            if (left.id === right.id || key !== canonicalShortcut(right.value)) continue;
            if (left.scope === "window" && right.scope === "window" && !windowContextsOverlap(left, right)) continue;
            recordConflict(left, right);
            recordConflict(right, left);
        }
    }
    return result;
}

export function shortcutIsEnabled(conflicts: ReadonlyMap<string, readonly ShortcutConflict[]>, id: string): boolean {
    return !conflicts.get(id)?.some(conflict => conflict.disables);
}
