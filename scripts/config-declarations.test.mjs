import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveToolConfigDeclarations, validateConfigDeclarations } from "./config-declarations.mjs";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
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

test("only adding a tool directory supplies frontend, settings, scoped ACL and background entries", async () => {
    const project = fileURLToPath(new URL("..", import.meta.url));
    const fixture = mkdtempSync(join(tmpdir(), "juju-tool-discovery-"));
    try {
        for (const directory of ["scripts", "out"]) mkdirSync(join(fixture, directory), { recursive: true });
        cpSync(join(project, "src"), join(fixture, "src"), { recursive: true });
        for (const path of ["scripts/build-builtin-tools.mjs", "scripts/config-declarations.mjs"]) {
            cpSync(join(project, path), join(fixture, path));
        }
        symlinkSync(join(project, "node_modules"), join(fixture, "node_modules"), "junction");
        const directory = join(fixture, "src/tools/discovery-fixture");
        cpSync(join(project, "scripts/fixtures/discovery-fixture"), directory, { recursive: true });
        const manifestPath = join(directory, "manifest.json");
        const manifestText = readFileSync(manifestPath, "utf8");
        const manifest = JSON.parse(manifestText);
        const generate = () => execFileSync(process.execPath, ["scripts/build-builtin-tools.mjs", "out"], {
            cwd: fixture, stdio: "pipe",
        });
        manifest.windows.detail.capabilities = ["shell:allow-execute"];
        writeFileSync(manifestPath, JSON.stringify(manifest));
        assert.throws(generate, /Invalid window capabilities: discovery-fixture\/detail/);
        writeFileSync(manifestPath, manifestText);
        generate();
        const generated = JSON.parse(readFileSync(join(fixture, "out/config_declarations.json"), "utf8"));
        assert.deepEqual(generated.tools[manifest.id].map(entry => entry.id), ["toolEnabled", "launcherKey", "globalShortcut", "sample"]);
        const native = readFileSync(join(fixture, "out/builtin_tools.rs"), "utf8");
        assert.match(native, /discovery-fixture\/manifest\.json.*Some\(include_str!.*discovery-fixture\.js/);
        assert.match(native, /echo\/manifest\.json.*None/);
        const capabilities = JSON.parse(readFileSync(join(fixture, "out/tool_capabilities.json"), "utf8"));
        const scoped = capabilities.filter(entry => entry.identifier.startsWith("builtin-discovery-fixture_"));
        assert.deepEqual(scoped.map(entry => entry.windows), [["builtin:discovery-fixture:main"], ["builtin:discovery-fixture:detail:*"]]);
        assert(scoped[0].permissions.includes("core:window:allow-minimize"));
        assert(!scoped[1].permissions.includes("core:window:allow-minimize"));
        assert(scoped.every(entry => entry.permissions.includes("core:window:allow-unmaximize")
            && entry.permissions.includes("core:window:allow-start-resize-dragging")));
        assert(!scoped.some(entry => entry.permissions.includes("core:window:allow-center")));
        assert(capabilities.find(entry => entry.identifier === "builtin-json_main").permissions.includes("core:window:allow-center"));

        const server = await createServer({
            root: fixture, configFile: false, cacheDir: join(fixture, ".vite"), logLevel: "silent",
            optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null },
        });
        try {
            const { builtinRoute, builtins } = await server.ssrLoadModule("/src/tools/builtins.ts");
            const route = builtinRoute("?builtin=discovery-fixture&view=detail&key=fixture");
            assert.equal(route.tool.id, manifest.id);
            assert.equal(route.view, "detail");
            assert.equal(route.tool.config[0].id, "sample");
            assert.equal(builtinRoute("?builtin=discovery-fixture&view=unknown"), null);
            assert.equal(builtins.filter(tool => tool.id === manifest.id).length, 1);
            await route.tool.loadSettings();
            assert.equal(typeof route.tool.resolvedSettings(), "function");
        } finally {
            await server.close();
        }

        const script = readFileSync(join(fixture, "out/discovery-fixture.js"), "utf8");
        const documents = new Map();
        const tasks = new Map();
        const registrations = [];
        const notifications = [];
        const windows = [];
        const openRuntime = () => {
            let id = 0;
            const context = createContext({
                jujuHost(message) {
                    const { op, ...args } = JSON.parse(message);
                    const io = value => {
                        const request = String(++id);
                        void Promise.resolve().then(() => context.jujuCompleteIo(request, JSON.stringify({ value })));
                        return { value: request };
                    };
                    switch (op) {
                        case "read": return JSON.stringify(io(documents.get(args.name) ?? { text: null, revision: null }));
                        case "write": {
                            assert.equal(args.revision, documents.get(args.name)?.revision ?? null);
                            const revision = String(id + 1);
                            documents.set(args.name, { text: args.text, revision });
                            return JSON.stringify(io(revision));
                        }
                        case "readConfig": return JSON.stringify(io({ values: { sample: 3 }, revision: "fixture" }));
                        case "now": return JSON.stringify({ value: { timestamp: 1000 } });
                        case "schedule": tasks.set(args.id, args.at); break;
                        case "cancel": tasks.delete(args.id); break;
                        case "openWindow": windows.push(args); break;
                        case "watchExternal": registrations.push(args); return JSON.stringify(io(null));
                        case "readExternal": return JSON.stringify(io("new file"));
                        case "watchConnection": return JSON.stringify(io("unknown"));
                        case "notify": notifications.push(args); return JSON.stringify(io(null));
                        case "query": return JSON.stringify(io({ rows: [[args.parameters[0]]] }));
                        default: throw new Error(`Unexpected host operation: ${op}`);
                    }
                    return JSON.stringify({ value: null });
                },
            });
            runInContext(script, context);
            return async (type, fields = {}) => (JSON.parse(await context.jujuDispatch(JSON.stringify({ type, ...fields })))).value;
        };
        const first = openRuntime();
        await first("start");
        assert.equal(tasks.get("tick"), 1100);
        await first("request", { method: "open" });
        assert.deepEqual(windows.map(({ window, key }) => [window, key]), [["detail", "fixture"]]);
        await first("request", { method: "watch-file", data: "/fixture/input.txt" });
        assert.deepEqual(registrations, [{ id: "fixture", path: "/fixture/input.txt" }]);
        await first("fileChanged", { id: "fixture" });
        await first("request", { method: "watch-mysql", data: "fixture-connection" });
        await first("connectionChanged", { previous: "unknown", state: "connected" });
        assert.deepEqual(notifications, [{ title: "隔离 MySQL 连接", body: "unknown → connected" }]);
        assert.equal(windows.at(-1).key, "mysql");
        assert.deepEqual(await first("request", { method: "query-mysql", data: "fixture-connection" }), { rows: [["fixture"]] });
        await first("task", { id: "tick" });
        assert.deepEqual(await first("request", { method: "status" }), {
            ticks: 1, file: "new file", connectionState: "connected", settings: { sample: 3 }, starts: "1",
        });
        await first("stop");
        assert.equal(tasks.size, 0);
        const second = openRuntime();
        await second("start");
        assert.deepEqual(await second("request", { method: "status" }), {
            ticks: 0, file: null, connectionState: "unknown", settings: { sample: 3 }, starts: "2",
        });
    } finally {
        rmSync(fixture, { recursive: true, force: true });
    }
});
