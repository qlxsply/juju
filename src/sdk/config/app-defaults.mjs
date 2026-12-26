export function resolveAppDefaults(entries, development) {
    return entries.map(entry => development && Object.hasOwn(entry, "developmentDefault")
        ? { ...entry, default: entry.developmentDefault }
        : entry);
}
