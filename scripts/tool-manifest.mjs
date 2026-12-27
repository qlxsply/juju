const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" && !!value.trim();
const flag = value => typeof value === "boolean";
const size = value => Number.isFinite(value) && value > 0;
const list = value => Array.isArray(value) && value.every(text) && new Set(value).size === value.length;
const identifier = value => text(value) && /^[a-z][a-z0-9-]{0,39}$/.test(value);

function fields(value, path, rules, required) {
    if (!record(value)) throw new Error(`${path}: expected an object`);
    for (const key of new Set([...required, ...Object.keys(value)])) {
        if (!Object.hasOwn(rules, key) || !rules[key](value[key])) {
            throw new Error(`${path}.${key}: unknown, missing or invalid field`);
        }
    }
}

export function validateManifest(spec, directory) {
    fields(spec, directory, {
        id: value => identifier(value) && value === directory,
        title: text, order: Number.isSafeInteger, defaultKey: value => text(value) && /^[A-Z0-9]$/.test(value),
        icon: value => text(value) && /\.(png|svg|ico)$/.test(value), iconClass: text,
        aliases: value => list(value) && value.every(identifier),
        settings: flag, shortcutSettings: flag, shortcutContexts: record, shortcutSources: Array.isArray,
        background: value => text(value) && /^[a-zA-Z0-9_-]+\.ts$/.test(value),
        backgroundStart: value => !!spec.background && ["startup", "onDemand"].includes(value),
        windows: value => record(value) && Object.hasOwn(value, "main"),
    }, ["id", "title", "order", "defaultKey", "icon", "windows"]);
    for (const [id, window] of Object.entries(spec.windows)) {
        const path = `${directory}.windows.${id}`;
        if (!identifier(id)) throw new Error(`${path}: invalid window name`);
        fields(window, path, {
            title: text, width: size, height: size,
            minWidth: v => size(v) && v <= window.width,
            minHeight: v => size(v) && v <= window.height,
            resizable: flag, temporary: flag, cascade: flag, fitHeight: flag, returnToLauncher: flag,
            prewarm: value => flag(value) && (!value || (id === "main" && !window.temporary && window.evictable === true)),
            evictable: value => flag(value) && (!value || (!window.temporary && !window.keyed)),
            decorations: v => v === false, keyed: v => flag(v) && !(id === "main" && v),
            restoreDefaultSize: v => flag(v) && !(v && window.resizable === false),
            maximizeOnFirstOpen: v => spec.settings && text(v) && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(v),
            handlesClose: flag, ready: v => list(v) && v.every(token => token === token.trim()),
            capabilities: v => list(v) && v.every(cap => cap === "minimize"
                || (cap === "custom-resize" && window.resizable !== false)),
        }, ["title", "width", "height"]);
    }
    for (const [index, source] of (spec.shortcutSources ?? []).entries()) {
        const path = `${directory}.shortcutSources.${index}`;
        fields(source, path, {
            defaults: record, labels: record, contexts: record, readOnly: list, fixedDeclarations: record,
        }, ["defaults", "labels", "contexts"]);
        for (const key of Object.keys(source.defaults)) {
            if (!/^[a-zA-Z0-9_-]+$/.test(key) || !text(source.defaults[key]) || !text(source.labels[key])
                || !list(source.contexts[key]) || !source.contexts[key].length) throw new Error(`${path}.${key}: invalid shortcut`);
        }
        for (const [key, fixed] of Object.entries(source.fixedDeclarations ?? {})) {
            fields(fixed, `${path}.fixedDeclarations.${key}`, { id: text, name: text, contexts: list, monaco: flag }, ["id", "name", "contexts"]);
        }
    }
}
