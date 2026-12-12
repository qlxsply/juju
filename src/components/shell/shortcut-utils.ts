import { canonicalShortcut as canonical } from "../../sdk/shortcuts.ts";

export function canonicalShortcut(value: string): string {
    return canonical(value) || (value.trim() ? "none" : "");
}
