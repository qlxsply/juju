import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { deriveToolConfigDeclarations, validateConfigDeclarations } from "./config-declarations.mjs";

const root = fileURLToPath(new URL("../src/tools/", import.meta.url));
const output = resolve(process.argv[2]);
const tools = [];
const windowCapabilities = [];
const allowedWindowCapabilities = {
    "minimize": ["core:window:allow-minimize"],
    "custom-resize": [
        "core:window:allow-start-resize-dragging", "core:window:allow-unmaximize",
        "core:window:allow-set-size", "core:window:allow-center",
    ],
};
const declarations = {
    version: 1,
    app: validateConfigDeclarations(JSON.parse(await readFile(new URL("../src/app/config-declarations.json", import.meta.url), "utf8")), "app"),
    tools: {},
};
const defaultKeys = new Set();
const ids = new Set();
const identifier = /^[a-z][a-z0-9-]{0,39}$/;

for (const directory of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!directory.isDirectory()) continue;
    const path = join(root, directory.name, "manifest.json");
    const spec = JSON.parse(await readFile(path, "utf8"));
    if (!identifier.test(spec.id) || directory.name !== spec.id || !spec.title || !spec.windows?.main
        || !Number.isSafeInteger(spec.order) || !/^[A-Z0-9]$/.test(spec.defaultKey) || defaultKeys.has(spec.defaultKey)) {
        throw new Error(`Invalid built-in tool declaration: ${path}`);
    }
    defaultKeys.add(spec.defaultKey);
    for (const source of spec.shortcutSources ?? []) {
        if (!source
            || !source.defaults || typeof source.defaults !== "object" || Array.isArray(source.defaults)
            || Object.entries(source.defaults).some(([path, value]) => !/^[a-zA-Z0-9_-]+$/.test(path)
                || typeof value !== "string" || !value.trim())
            || (source.fixedDeclarations !== undefined
                && (!source.fixedDeclarations || typeof source.fixedDeclarations !== "object" || Array.isArray(source.fixedDeclarations)))) {
            throw new Error(`Invalid shortcut source: ${path}`);
        }
    }
    for (const id of [spec.id, ...(spec.aliases ?? [])]) {
        if (!identifier.test(id) || ids.has(id)) throw new Error(`Duplicate or invalid tool identity ${id}`);
        ids.add(id);
    }
    for (const [id, window] of Object.entries(spec.windows)) {
        if (!identifier.test(id) || !window.title || ![window.width, window.height].every(value => Number.isFinite(value) && value > 0)
            || (window.minWidth !== undefined && !(window.minWidth > 0 && window.minWidth <= window.width))
            || (window.minHeight !== undefined && !(window.minHeight > 0 && window.minHeight <= window.height))
            || (window.maximizeOnFirstOpen !== undefined
                && (!spec.settings || typeof window.maximizeOnFirstOpen !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(window.maximizeOnFirstOpen)))
            || (id === "main" && window.keyed)) {
            throw new Error(`Invalid window ${spec.id}/${id}`);
        }
    }
    const directoryPath = dirname(path);
    const declarationsPath = join(directoryPath, "config-declarations.json");
    let declarationText;
    try {
        declarationText = await readFile(declarationsPath, "utf8");
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    declarations.tools[spec.id] = deriveToolConfigDeclarations(spec, declarationText === undefined
        ? []
        : JSON.parse(declarationText));
    const entries = declarations.tools[spec.id];
    for (const [id, window] of Object.entries(spec.windows)) {
        if (window.maximizeOnFirstOpen !== undefined && !entries.some(entry =>
            entry.id === window.maximizeOnFirstOpen && entry.kind === "config" && entry.valueType === "boolean")) {
            throw new Error(`${spec.id}: maximizeOnFirstOpen must reference a boolean configuration`);
        }
        if (window.capabilities !== undefined) {
            const declared = window.capabilities;
            if (!Array.isArray(declared) || !declared.length || new Set(declared).size !== declared.length
                || declared.some(capability => typeof capability !== "string" || !Object.hasOwn(allowedWindowCapabilities, capability))
                || (declared.includes("custom-resize") && (window.decorations !== false || window.resizable === false))) {
                throw new Error(`Invalid window capabilities: ${spec.id}/${id}`);
            }
            windowCapabilities.push({
                identifier: `builtin-${spec.id}_${id}`,
                windows: [`builtin:${spec.id}:${id}${window.keyed ? ":*" : ""}`],
                permissions: declared.flatMap(capability => allowedWindowCapabilities[capability]),
            });
        }
    }
    await stat(join(directoryPath, "ui.tsx"));
    if (spec.settings) await stat(join(directoryPath, "settings.tsx"));
    const icon = resolve(directoryPath, spec.icon);
    await stat(icon);
    let background = "None";
    if (spec.background) {
        if (!/^[a-zA-Z0-9_-]+\.ts$/.test(spec.background)) throw new Error(`Invalid background entry: ${path}`);
        const outfile = join(output, `${spec.id}.js`);
        const result = await build({
            entryPoints: [join(directoryPath, spec.background)], outfile, bundle: true, platform: "neutral",
            format: "iife", target: "es2020", write: false, metafile: true,
        });
        if (Object.values(result.metafile.outputs).some(entry => entry.imports.length)) {
            throw new Error(`Background script has external dependencies: ${path}`);
        }
        await writeFile(outfile, result.outputFiles[0].contents);
        background = `Some(include_str!(concat!(env!("OUT_DIR"), "/${spec.id}.js")))`;
    }
    const nativeIcon = icon.toLowerCase().endsWith(".png") ? `include_bytes!(${JSON.stringify(icon.replaceAll("\\", "/"))})` : "&[]";
    tools.push(`(include_str!(${JSON.stringify(path.replaceAll("\\", "/"))}), ${nativeIcon}, ${background})`);
}
await writeFile(join(output, "builtin_tools.rs"), `&[\n${tools.join(",\n")}\n]\n`);
await writeFile(join(output, "config_declarations.json"), `${JSON.stringify(declarations, null, 2)}\n`);
await writeFile(join(output, "tool_capabilities.json"), `${JSON.stringify(windowCapabilities, null, 2)}\n`);
