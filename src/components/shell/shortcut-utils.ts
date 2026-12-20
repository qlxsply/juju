import { canonicalShortcut as canonical } from "../../sdk/config/shortcuts.ts";

export function canonicalShortcut(value: string): string {
    return canonical(value) || (value.trim() ? "none" : "");
}
