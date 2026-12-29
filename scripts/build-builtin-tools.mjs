import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { validateManifest } from "./tool-manifest.mjs";
import { resolveToolIcon } from "./tool-icon.mjs";
import { deriveToolConfigDeclarations, validateConfigDeclarations } from "./config-declarations.mjs";
import { resolveAppDefaults } from "../src/sdk/config/app-defaults.mjs";

const root = fileURLToPath(new URL("../src/tools/", import.meta.url));
const checkOnly = process.argv[2] === "--check";
const output = resolve(checkOnly ? "dist" : process.argv[2]);
const tools = [];
const windowCapabilities = [];
const allowedWindowCapabilities = {
    "minimize": ["core:window:allow-minimize"],
    "custom-resize": [
        "core:window:allow-start-resize-dragging", "core:window:allow-unmaximize",
    ],
};
const appEntries = JSON.parse(await readFile(new URL("../src/app/config-declarations.json", import.meta.url), "utf8"));
const production = validateConfigDeclarations(appEntries, "app");
const development = validateConfigDeclarations(resolveAppDefaults(appEntries, true), "app");
const declarations = {
    version: 1,
    app: process.env.CARGO_FEATURE_PRODUCTION ? production : development,
    tools: {},
};
const defaultKeys = new Set();
const orders = new Set();
const ids = new Set();

for (const directory of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!directory.isDirectory()) continue;
    const path = join(root, directory.name, "manifest.json");
    const spec = JSON.parse(await readFile(path, "utf8"));
    validateManifest(spec, directory.name);
    if (orders.has(spec.order)) throw new Error(`${path}: duplicate order ${spec.order}`);
    orders.add(spec.order);
    if (defaultKeys.has(spec.defaultKey)) throw new Error(`${path}: duplicate defaultKey ${spec.defaultKey}`);
    defaultKeys.add(spec.defaultKey);
    for (const id of [spec.id, ...(spec.aliases ?? [])]) {
        if (ids.has(id)) throw new Error(`Duplicate tool identity ${id}`);
        ids.add(id);
    }
    const directoryPath = dirname(path);
    if (spec.id === "vault") {
        const profile = JSON.parse(await readFile(join(directoryPath, "protected-document.json"), "utf8"));
        const groups = ["statuses", "highRisk", "secret", "partial", "warnings"];
        if (profile.tool !== spec.id || profile.view !== "main" || profile.format !== "juju-vault"
            || profile.suffix !== ".vault.json" || profile.verification !== "JUJU_VAULT_VERIFICATION_V1"
            || spec.background
            || groups.some(key => !Array.isArray(profile[key]) || !profile[key].length
                || profile[key].some(item => typeof item !== "string" || !item.trim()))
            || !profile.statuses.includes("正常") || !Array.isArray(profile.accountFields?.网站)
            || Object.entries(profile.accountFields).some(([type, fields]) => !type.trim()
                || !Array.isArray(fields) || new Set(fields).size !== fields.length
                || fields.some(field => typeof field !== "string" || !field.trim()))) {
            throw new Error(`${path}: invalid protected document profile`);
        }
    }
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
        const declared = window.capabilities ?? (window.resizable === false ? [] : ["minimize"]);
        const capabilities = new Set(declared);
        if (window.resizable !== false) capabilities.add("custom-resize");
        const permissions = [...capabilities].flatMap(capability => allowedWindowCapabilities[capability]);
        if (window.restoreDefaultSize) permissions.push("core:window:allow-set-size", "core:window:allow-center");
        if (permissions.length) {
            windowCapabilities.push({
                identifier: `builtin-${spec.id}_${id}`,
                windows: [`builtin:${spec.id}:${id}${window.keyed ? ":*" : ""}`],
                permissions,
            });
        }
    }
    for (const entry of ["ui.tsx", ...(spec.settings ? ["settings.tsx"] : [])]) {
        if (!(await stat(join(directoryPath, entry))).isFile()) throw new Error(`${path}: invalid entry ${entry}`);
    }
    const { file: icon, source } = resolveToolIcon(resolve(root, ".."), directoryPath, spec.icon);
    if (!(await stat(icon)).isFile()) throw new Error(`${path}: invalid icon ${icon}`);
    if (source && !(await stat(resolve(root, "../../assets/icon-sources", source))).isFile()) {
        throw new Error(`${path}: invalid icon source ${source}`);
    }
    let background = "None";
    if (spec.background) {
        const outfile = join(output, `${spec.id}.js`);
        const result = await build({
            entryPoints: [join(directoryPath, spec.background)], outfile, bundle: true, platform: "neutral",
            format: "iife", target: "es2020", write: false, metafile: true,
        });
        if (Object.values(result.metafile.outputs).some(entry => entry.imports.length)) {
            throw new Error(`Background script has external dependencies: ${path}`);
        }
        if (!checkOnly) await writeFile(outfile, result.outputFiles[0].contents);
        background = `Some(include_str!(concat!(env!("OUT_DIR"), "/${spec.id}.js")))`;
    }
    const nativeIcon = icon.toLowerCase().endsWith(".png") ? `include_bytes!(${JSON.stringify(icon.replaceAll("\\", "/"))})` : "&[]";
    tools.push(`(include_str!(${JSON.stringify(path.replaceAll("\\", "/"))}), ${nativeIcon}, ${background})`);
}
if (!checkOnly) {
    await writeFile(join(output, "builtin_tools.rs"), `&[\n${tools.join(",\n")}\n]\n`);
    await writeFile(join(output, "config_declarations.json"), `${JSON.stringify(declarations, null, 2)}\n`);
    await writeFile(join(output, "tool_capabilities.json"), `${JSON.stringify(windowCapabilities, null, 2)}\n`);
}
