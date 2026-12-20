import { canonicalShortcut } from "../../sdk/config/shortcuts.ts";
import manifest from "./manifest.json" with { type: "json" };

/** Only Monaco combinations explicitly supported by JuJu are listed here. */
export const monacoShortcuts = Object.entries(manifest.shortcutSources[0].fixedDeclarations)
    .filter(([, entry]) => "monaco" in entry && entry.monaco)
    .map(([value, { id, name }]) => ({ value, label: name, id }));

export interface EditorKeyEvent {
    key: string;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    isComposing: boolean;
    getModifierState?: (key: string) => boolean;
}

export function blockEditorShortcut(event: EditorKeyEvent, custom: readonly string[], allowed = monacoShortcuts.map(item => item.value)): boolean {
    if (event.isComposing || ["Control", "Alt", "Meta", "Shift", "AltGraph", "Dead", "Process"].includes(event.key)) return false;
    const key = event.key === " " ? "Space" : event.key;
    const hasModifier = event.ctrlKey || event.altKey || event.metaKey;
    const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/i.test(key);
    if (!hasModifier && !functionKey) return false;
    // Preserve standard selection/navigation and accessibility without treating
    // plain typing, IME, or AltGr input as an application command.
    if (event.getModifierState?.("AltGraph")) return false;
    if (event.ctrlKey && !event.altKey && !event.metaKey &&
        ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Backspace", "Delete"].includes(key)) return false;
    const candidate = canonicalShortcut([
        event.ctrlKey ? "Ctrl" : "", event.altKey ? "Alt" : "",
        event.shiftKey ? "Shift" : "", event.metaKey ? "Win" : "", key,
    ].filter(Boolean).join("+"));
    return ![...allowed, ...custom].some(value => canonicalShortcut(value) === candidate);
}
