import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveToolConfigDeclarations, validateConfigDeclarations } from "./config-declarations.mjs";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { configDefault } from "../src/sdk/config-defaults.ts";

const setting = { id: "indent", name: "缩进", kind: "config", valueType: "integer", editable: true, default: 2, min: 1, max: 8 };
const shortcut = { id: "save", name: "保存", kind: "shortcut", scope: "window", editable: true, default: "Alt+S", contexts: ["editor"] };

test("accepts declared values and separates configuration from shortcut identities", () => {
    assert.equal(validateConfigDeclarations([setting, shortcut, { ...shortcut, id: "indent" }], "test").length, 3);
    const entries = [setting, { ...shortcut, id: "indent" }];
    assert.equal(configDefault(entries, "indent", "number"), 2);
    assert.equal(configDefault(entries, "indent", "string", "shortcut"), "Alt+S");
});

test("rejects duplicate identities and invalid defaults", () => {
    assert.throws(() => validateConfigDeclarations([setting, { ...setting }], "test"), /duplicate/);
    assert.throws(() => validateConfigDeclarations([{ ...setting, default: 9 }], "test"), /integer/);
    assert.throws(() => validateConfigDeclarations([{ ...setting, min: 9, max: 1 }], "test"), /integer/);
    assert.throws(() => validateConfigDeclarations([{ ...setting, valueType: "boolean" }], "test"), /boolean/);
});

test("rejects invalid shortcut metadata and invalid clearable defaults", () => {
    assert.throws(() => validateConfigDeclarations([{ ...shortcut, scope: "system" }], "test"), /shortcut/);
    assert.throws(() => validateConfigDeclarations([{ ...shortcut, default: "None" }], "test"), /shortcut/);
    assert.doesNotThrow(() => validateConfigDeclarations([{ ...shortcut, default: "None", allowNone: true }], "test"));
    assert.throws(() => validateConfigDeclarations([{ ...shortcut, contexts: ["bad/context"] }], "test"), /shortcut/);
    assert.throws(() => validateConfigDeclarations([{ ...shortcut, default: "Ctrl++" }], "test"), /shortcut/);
    assert.throws(() => validateConfigDeclarations([{ ...shortcut, default: "Ctrl+Control+S" }], "test"), /shortcut/);
});

test("projects tool shortcuts from their single manifest source", () => {
    for (const owner of ["json", "toto"]) {
        const manifest = JSON.parse(readFileSync(new URL(`../src/tools/${owner}/manifest.json`, import.meta.url), "utf8"));
        const ordinary = JSON.parse(readFileSync(new URL(`../src/tools/${owner}/config-declarations.json`, import.meta.url), "utf8"));
        const output = deriveToolConfigDeclarations(manifest, ordinary);
        const source = manifest.shortcutSources[0];
        for (const [id, value] of Object.entries(source.defaults)) {
            const entry = output.find(entry => entry.kind === "shortcut" && entry.id === id);
            assert.equal(entry.default, value);
            assert.deepEqual(entry.contexts, source.contexts[id]);
            assert.equal(entry.editable, !source.readOnly.includes(id));
        }
        for (const value of Object.keys(source.fixedDeclarations)) {
            const entry = output.find(entry => entry.kind === "shortcut" && entry.id === source.fixedDeclarations[value].id);
            assert.equal(entry.default, value);
            assert.equal(entry.editable, false);
        }
        assert(output.some(entry => entry.id === "toolEnabled" && entry.default === true));
        assert(output.some(entry => entry.id === "launcherKey" && entry.default === manifest.defaultKey));
    }
});

test("tool projection rejects missing metadata and duplicate reserved identities", () => {
    const manifest = JSON.parse(readFileSync(new URL("../src/tools/json/manifest.json", import.meta.url), "utf8"));
    delete manifest.shortcutSources[0].contexts.Save;
    assert.throws(() => deriveToolConfigDeclarations(manifest), /missing shortcut metadata/);
    const simple = { id: "example", defaultKey: "E", settings: false };
    assert.throws(() => deriveToolConfigDeclarations(simple, [
        { id: "toolEnabled", name: "冲突", kind: "config", valueType: "boolean", default: true, editable: true },
    ]), /duplicate/);
});

test("launcher declarations require one ASCII letter or digit", () => {
    const manifest = { id: "example", defaultKey: "7" };
    assert.doesNotThrow(() => deriveToolConfigDeclarations(manifest));
    for (const key of ["Ctrl+J", "F1", "中", "None", ""]) {
        assert.throws(() => deriveToolConfigDeclarations({ ...manifest, defaultKey: key }), /shortcut/);
    }
});

test("rejects invalid choices and malformed declarations", () => {
    assert.throws(() => validateConfigDeclarations([{ ...setting, valueType: "string", default: "x", choices: ["y"] }], "test"), /choices/);
    assert.throws(() => validateConfigDeclarations([{ ...setting, id: "../bad" }], "test"), /invalid declaration/);
});

test("application and tool declaration files are valid and exclude derived directories", () => {
    for (const owner of ["app", "json", "toto"]) {
        const path = owner === "app" ? "../src/app/config-declarations.json" : `../src/tools/${owner}/config-declarations.json`;
        const entries = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
        assert.doesNotThrow(() => validateConfigDeclarations(entries, owner));
        assert(!entries.some(entry => entry.id === "dataRoot" || entry.id === "pendingDataRoot"));
    }
});

test("a new tool directory is discovered by the native build and frontend without a background", async () => {
    const project = fileURLToPath(new URL("..", import.meta.url));
    const fixture = mkdtempSync(join(tmpdir(), "juju-tool-discovery-"));
    try {
        for (const directory of ["scripts", "src/app", "src/tools", "out"]) mkdirSync(join(fixture, directory), { recursive: true });
        for (const path of [
            "scripts/build-builtin-tools.mjs", "scripts/config-declarations.mjs",
            "src/app/config-declarations.json", "src/tools/builtins.ts",
        ]) cpSync(join(project, path), join(fixture, path));
        symlinkSync(join(project, "node_modules"), join(fixture, "node_modules"), "junction");
        const directory = join(fixture, "src/tools/discovery-fixture");
        mkdirSync(directory);
        const manifest = {
            id: "discovery-fixture", title: "发现测试", order: 10, defaultKey: "Z", icon: "./icon.svg",
            windows: { main: { title: "主窗口", width: 640, height: 440 } },
        };
        const shortcut = { id: "refresh", name: "刷新", kind: "shortcut", scope: "window", contexts: ["main"], editable: false, default: "F5" };
        writeFileSync(join(directory, "manifest.json"), JSON.stringify(manifest));
        writeFileSync(join(directory, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
        writeFileSync(join(directory, "ui.tsx"), "export default function Window() { return null; }");
        const path = join(directory, "config-declarations.json");
        const generate = () => execFileSync(process.execPath, ["scripts/build-builtin-tools.mjs", "out"], {
            cwd: fixture, stdio: "pipe",
        });
        writeFileSync(path, JSON.stringify([{ ...shortcut, contexts: ["missing"] }]));
        assert.throws(generate, /unknown shortcut context/);
        writeFileSync(path, JSON.stringify([setting, shortcut]));
        generate();
        const generated = JSON.parse(readFileSync(join(fixture, "out/config_declarations.json"), "utf8"));
        assert.deepEqual(generated.tools[manifest.id].map(entry => entry.id), ["toolEnabled", "launcherKey", "indent", "refresh"]);
        const native = readFileSync(join(fixture, "out/builtin_tools.rs"), "utf8");
        assert.match(native, /discovery-fixture\/manifest\.json.*None/);

        const server = await createServer({
            root: fixture, configFile: false, cacheDir: join(fixture, ".vite"), logLevel: "silent",
            optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null },
        });
        try {
            const { builtinRoute } = await server.ssrLoadModule("/src/tools/builtins.ts");
            const route = builtinRoute("?builtin=discovery-fixture");
            assert.equal(route.tool.id, manifest.id);
            assert.deepEqual(route.tool.config, [setting, shortcut]);
            assert.equal(route.view, "main");
        } finally {
            await server.close();
        }
    } finally {
        rmSync(fixture, { recursive: true, force: true });
    }
});
