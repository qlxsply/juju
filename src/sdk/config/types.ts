export type ConfigFile = "settings" | "shortcuts";

export interface ConfigSnapshot {
    values: Record<string, unknown>;
    revision: string;
}

interface Declaration {
    id: string;
    name: string;
    editable: boolean;
}

export type ConfigDeclaration = Declaration & (
    | { kind: "config"; valueType: "boolean"; default: boolean }
    | { kind: "config"; valueType: "integer"; default: number; min?: number; max?: number }
    | { kind: "config"; valueType: "string"; default: string; choices?: readonly string[]; format?: "unsignedInteger" | "optionalClockTime" }
    | { kind: "config"; valueType: "stringArray"; default: readonly string[] }
    | { kind: "shortcut"; default: string; allowNone?: boolean } & (
        | { scope: "global" | "launcher" }
        | { scope: "window"; contexts: readonly string[] }
    )
);
