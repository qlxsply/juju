export function resolveAppDefaults<T extends { default: unknown }>(entries: readonly T[], development: boolean): T[];
