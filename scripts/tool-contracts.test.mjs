import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { build } from "esbuild";
import { validateManifest } from "./tool-manifest.mjs";

const fixture = JSON.parse(await readFile(new URL("../src/tools/json/manifest.json", import.meta.url), "utf8"));

test("manifest rejects invalid host and UI fields before runtime", () => {
    validateManifest(fixture, "json");
    for (const [key, value] of Object.entries({
        ready: "guard", resizable: "false", minWidth: "1200", handlesClose: 1,
        capabilities: ["unknown"], keyed: true, fitHieght: true, title: "",
    })) {
        const spec = globalThis.structuredClone(fixture);
        spec.windows.main[key] = value;
        assert.throws(() => validateManifest(spec, "json"), new RegExp(`json.windows.main.${key}`));
    }
    for (const aliases of ["tool", [1], ["bad alias"], ["same", "same"]]) {
        assert.throws(() => validateManifest({ ...fixture, aliases }, "json"), /aliases/);
    }
    assert.throws(() => validateManifest({ ...fixture, settings: "true" }, "json"), /settings/);
});

// Bundle the real TS modules in memory, including on Node versions without type stripping.
const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            export { metadataReader } from "./src/sdk/database/metadata";
            export { parseConnections, formatConnections } from "./src/tools/mysql/connections";
            export { browserDocuments } from "./src/services/browser/documents";
            export { JsonDocuments } from "./src/tools/json/documents";
        `,
    },
    bundle: true, format: "esm", platform: "node", write: false,
});
const sdk = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(bundle.outputFiles[0].text)}`);

test("metadata maps named columns independently of order and follows the page cursor", async () => {
    const requests = [];
    const reader = sdk.metadataReader(async request => {
        requests.push(request);
        return request.after
            ? { columns: ["TABLE_TYPE", "TABLE_NAME", "TABLE_COMMENT"], rows: [["VIEW", "b", null]] }
            : { columns: ["table_comment", "table_name", "table_type"], rows: [["note", "a", "BASE TABLE"]], next: "a" };
    });
    assert.deepEqual(await reader.objects("db"), [
        { name: "a", kind: "table", comment: "note" }, { name: "b", kind: "view", comment: "" },
    ]);
    assert.deepEqual(requests.map(request => request.after), [undefined, "a"]);
});

test("metadata rejects malformed fields, invalid object kinds and cursor cycles", async () => {
    for (const page of [
        { columns: ["schema_name"], rows: [[42]] },
        { columns: ["name"], rows: [["db"]] },
        { columns: ["schema_name"], rows: [], next: "a" },
        { columns: ["schema_name"], rows: [["db"]], next: "a" },
    ]) await assert.rejects(sdk.metadataReader(async () => page).schemas(), /元数据/);
    await assert.rejects(sdk.metadataReader(async () => ({
        columns: ["table_name", "table_type", "table_comment"], rows: [["a", "other", ""]],
    })).objects("db"), /table_type/);
});

test("MySQL tool retains literal passwords and certificate flags across CSV round trips", () => {
    const profile = {
        name: "dev", password: 'a,"b"\r\nc',
        config: {
            id: "99c3ea4e-a579-471f-b23a-2912d3be6f42", host: "localhost", port: 3306,
            user: "dev", transport: "verifyCa", hasCaCert: true, useClientCert: true,
            connectTimeoutSec: 10, readTimeoutSec: 30,
        },
    };
    const text = sdk.formatConnections([profile]);
    const [saved] = sdk.parseConnections(text);
    assert.equal(saved.password, profile.password);
    assert.equal(saved.config.useClientCert, true);
    assert.equal(saved.config.hasCaCert, true);
    assert.equal(sdk.formatConnections([saved]), text);
});

test("browser document adapter preserves JSON import order, tool isolation and revision conflicts", async t => {
    const values = Object.create(null);
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: Object.assign(values, {
        getItem: key => values[key] ?? null,
        setItem: (key, value) => { values[key] = value; },
        removeItem: key => { delete values[key]; },
    }) });
    t.after(() => {
        if (original) Object.defineProperty(globalThis, "localStorage", original);
        else delete globalThis.localStorage;
    });
    const files = sdk.browserDocuments("json");
    await new sdk.JsonDocuments(files).import([{ name: "a.json", text: "1" }, { name: "b.json", text: "2" }]);
    const rows = await new sdk.JsonDocuments(files).list();
    assert.deepEqual(rows.map(row => row.fileName), ["b.json", "a.json"]);
    assert.deepEqual(await sdk.browserDocuments("other").listFiles("documents"), []);
    await assert.rejects(files.writeDocument("documents/a.json", "3", null), /已变更/);
});

test("MySQL storage owns certificate paths; sessions receive PEM data and close once on abort", async t => {
    const output = await build({
        stdin: {
            resolveDir: process.cwd(),
            contents: `
                export * from "./src/tools/mysql/storage";
                export { openMysqlSession } from "./src/sdk/database/mysql";
            `,
        },
        bundle: true, format: "esm", platform: "node", write: false,
    });
    const calls = [];
    const id = "6febf677-7e80-45bd-a60f-50f7756f76f0";
    const pem = `certificates/${id}/ca.pem`;
    const invoke = async (command, args) => {
        calls.push({ command, args });
        switch (command) {
            case "read_tool_document":
                return args.name === pem ? { text: "saved-ca", revision: "r1" } : { text: null, revision: null };
            case "open_mysql_session": return "temporary";
            case "validate_mysql_tls": case "close_mysql_session": return;
            case "commit_tool_documents": return "r2";
            case "run_mysql_statement": return args.execute ? { rowsAffected: "1" } : { columns: ["n"], rows: [[1]] };
            case "read_mysql_metadata": return { columns: ["server_version"], rows: [["8.0"]] };
            default: throw new Error(`Unexpected command ${command}`);
        }
    };
    // Inject the native transport below the real SDK. No browser or database is needed.
    globalThis.isTauri = true;
    t.after(() => { delete globalThis.window; delete globalThis.isTauri; });
    const api = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(output.outputFiles[0].text)}`);
    globalThis.window = { location: { search: "?instance=first" }, __TAURI_INTERNALS__: { invoke } };
    const controller = new globalThis.AbortController();
    const config = { id, transport: "verifyCa", hasCaCert: true, useClientCert: false };
    const options = await api.connectionOptions({ config, password: "test-only" });
    const session = await api.openMysqlSession(options, controller.signal);
    const open = calls.find(c => c.command === "open_mysql_session").args;
    assert.equal(open.certificates.ca, "saved-ca");
    assert.equal(open.password, "test-only");
    assert.equal(open.instance, "first");
    assert.equal(await session.metadata.version(), "8.0");
    assert.deepEqual((await session.query("SELECT ? AS n", [1])).rows, [[1]]);
    assert.equal((await session.execute("UPDATE example SET n = ?", [2])).rowsAffected, "1");
    assert.deepEqual(calls.filter(c => c.command === "run_mysql_statement").map(c =>
        [c.args.session, c.args.execute, c.args.parameters]), [["temporary", false, [1]], ["temporary", true, [2]]]);
    const revision = await api.commitMysqlConnections("csv", "r0", id, "verifyCa", { ...config, ca: "new-ca" }, controller.signal);
    assert.equal(revision, "r2");
    const commit = calls.find(c => c.command === "commit_tool_documents").args;
    assert.deepEqual(commit.primary, { name: "connections.csv", text: "csv", revision: "r0" });
    assert.deepEqual(commit.related[0], { name: pem, text: "new-ca", revision: "r1" });
    controller.abort();
    await session.close();
    assert.equal(calls.filter(c => c.command === "close_mysql_session").length, 1);
    await assert.rejects(session.metadata.version(), { name: "AbortError" });
});
