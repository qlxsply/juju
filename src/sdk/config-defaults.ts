/** Read a typed default from a build-validated declaration list. */
export function configDefault(
    declarations: readonly { id: string; kind: string; default: unknown }[],
    id: string,
    expected: "boolean",
    kind?: "config" | "shortcut",
): boolean;
export function configDefault(
    declarations: readonly { id: string; kind: string; default: unknown }[],
    id: string,
    expected: "number",
    kind?: "config" | "shortcut",
): number;
export function configDefault(
    declarations: readonly { id: string; kind: string; default: unknown }[],
    id: string,
    expected: "string",
    kind?: "config" | "shortcut",
): string;
export function configDefault(
    declarations: readonly { id: string; kind: string; default: unknown }[],
    id: string,
    expected: "stringArray",
    kind?: "config" | "shortcut",
): string[];
export function configDefault(
    declarations: readonly { id: string; kind: string; default: unknown }[],
    id: string,
    expected: "boolean" | "number" | "string" | "stringArray",
    kind: "config" | "shortcut" = "config",
): boolean | number | string | string[] {
    const entry = declarations.find(item => item.id === id && item.kind === kind);
    if (expected === "stringArray") {
        if (!entry || !Array.isArray(entry.default) || entry.default.some(value => typeof value !== "string")) {
            throw new Error(`配置默认值无效：${id}`);
        }
        return [...entry.default] as string[];
    }
    if (!entry || typeof entry.default !== expected) throw new Error(`配置默认值无效：${id}`);
    return entry.default as boolean | number | string;
}
