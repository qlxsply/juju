/**
 * A window shortcut may list multiple contexts when it is active in each of
 * them. Context identifiers are owned by the tool, so separate tools never
 * conflict merely because they use the same context name.
 */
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
    return canonicalShortcut(value) === "escape";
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
    return !!key && key === canonicalShortcut([
        event.ctrlKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.metaKey ? "Super" : "",
        event.shiftKey ? "Shift" : "", event.key === " " ? "Space" : event.key,
    ].filter(Boolean).join("+"));
}

function sameContext(left: ShortcutDeclaration, right: ShortcutDeclaration): boolean {
    if (left.owner !== right.owner) return false;
    // Missing contexts mean the whole tool: conservatively overlap every context.
    if (!left.contexts?.length || !right.contexts?.length) return true;
    return left.contexts.some(context => right.contexts?.includes(context));
}

/**
 * Returns all collisions, including non-disabling global/window collisions on
 * the window side. This permits both fields to explain the conflict in the UI
 * without disabling the window shortcut.
 */
export function findShortcutConflicts(entries: readonly ShortcutDeclaration[]): Map<string, ShortcutConflict[]> {
    const result = new Map<string, ShortcutConflict[]>();
    const add = (id: string, other: string, disables: boolean) => {
        const conflicts = result.get(id) ?? [];
        conflicts.push({ other, disables });
        result.set(id, conflicts);
    };
    for (let index = 0; index < entries.length; index++) {
        const left = entries[index]!;
        const key = canonicalShortcut(left.value);
        if (!key) continue;
        for (const right of entries.slice(index + 1)) {
            if (left.id === right.id || key !== canonicalShortcut(right.value)) continue;
            if (left.scope === "window" && right.scope === "window" && !sameContext(left, right)) continue;
            add(left.id, right.id, left.scope === "global" || right.scope === "window");
            add(right.id, left.id, right.scope === "global" || left.scope === "window");
        }
    }
    return result;
}

export function shortcutIsEnabled(conflicts: ReadonlyMap<string, readonly ShortcutConflict[]>, id: string): boolean {
    return !conflicts.get(id)?.some(conflict => conflict.disables);
}
