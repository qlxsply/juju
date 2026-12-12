import assert from "node:assert/strict";
import test from "node:test";
import { JsonDocuments } from "../src/tools/json/documents.ts";
import { normalizeJsonSettings, shortcutError } from "../src/tools/json/preferences.ts";
import { ToolServiceError } from "../src/sdk/errors.ts";

function mountFiles() {
    const files = new Map();
    let nextRevision = 0;
    let failFinalIndex = false;
    const put = (name, text) => files.set(name, { text, revision: String(++nextRevision) });
    const store = {
        async readDocument(name) {
            return files.get(name) ?? { text: null, revision: null };
        },
        async writeDocument(name, text, expected) {
            if (((await this.readDocument(name)).revision) !== expected) {
                throw new ToolServiceError({ code: "conflict", message: "文档已变更", retryable: false });
            }
            if (name === "metadata.json" && failFinalIndex && !JSON.parse(text).pendingMove) {
                failFinalIndex = false;
                throw new Error("simulated index failure");
            }
            put(name, text);
            return files.get(name).revision;
        },
        async listFiles(folder) {
            const prefix = `${folder}/`;
            return [...files.keys()].filter(name => name.startsWith(prefix))
                .map(name => ({ name: name.slice(prefix.length), modifiedAtUtc: null }));
        },
        async moveFile(from, to) {
            assert(files.has(from));
            assert(!files.has(to));
            files.set(to, files.get(from));
            files.delete(from);
        },
    };
    return {
        store, put, files,
        failNextFinalIndex: () => { failFinalIndex = true; },
    };
}

test("maintains external JSON conflict protection and only confirmed overwrite replaces it", async () => {
    const { store, put } = mountFiles();
    const docs = new JsonDocuments(store);
    const created = await docs.create();
    const id = created.document.id;
    const file = `documents/${created.document.fileName}`;
    put(file, '{"external":true}');
    await assert.rejects(docs.save(id, '{"editor":true}', created.revision), /外部修改/);
    assert.equal((await docs.open(id)).content, '{"external":true}');
    const revision = await docs.save(id, '{"editor":true}');
    assert.deepEqual(await store.readDocument(file), { text: '{"editor":true}', revision });
});

test("recovers completed renames and deletions after their final index write fails", async () => {
    const { store, files, failNextFinalIndex } = mountFiles();
    const docs = new JsonDocuments(store);
    const { document } = await docs.create();
    failNextFinalIndex();
    await assert.rejects(docs.rename(document.id, "算费参数.JSON"), /simulated/);
    assert.equal(files.get("documents/算费参数.JSON").text, "{}");
    const reloaded = new JsonDocuments(store);
    const [renamed] = await reloaded.list();
    assert.equal(renamed.id, document.id);
    assert.equal(renamed.fileName, "算费参数.JSON");
    failNextFinalIndex();
    await assert.rejects(reloaded.trash(document.id), /simulated/);
    assert.deepEqual(await new JsonDocuments(store).list(), []);
    const trash = [...files.entries()].find(([path]) => path.startsWith(".trash/"));
    assert.equal(trash?.[1].text, "{}");
});

test("rebuilds an invalid index without changing documents and imports collisions independently", async () => {
    const { store, put, files } = mountFiles();
    put("metadata.json", "{invalid");
    put("documents/Existing.json", "{original}");
    const docs = new JsonDocuments(store);
    const [existing] = await docs.list();
    assert.equal(existing.fileName, "Existing.json");
    assert.equal(existing.source.kind, "recovered");
    assert([...files].some(([name, value]) => name.startsWith("metadata.corrupt-") && value.text === "{invalid"));
    const imported = await docs.import([
        { name: "existing.json", text: "{\"one\":1}" },
        { name: "existing.JSON", text: "{\"two\":2}" },
    ]);
    assert.deepEqual(imported.map(row => row.fileName), ["existing-2.json", "existing-3.json"]);
    assert.equal((await docs.open(imported[1].id)).content, "{\"two\":2}");
    assert.equal((await docs.open(existing.id)).content, "{original}");
    await docs.reorder(imported[1].id, 0);
    assert.deepEqual((await new JsonDocuments(store).list()).map(row => row.order), [0, 1, 2]);
    assert.equal((await docs.list())[0].id, imported[1].id);
});

test("ignores unknown settings, validates known fields, and allows compatible shortcut contexts", () => {
    const settings = normalizeJsonSettings({
        indentSize: 4, futureSetting: { enabled: true },
        shortcuts: { futureAction: 42, CopyText: "Delete" },
    });
    assert.equal(settings.indentSize, 4);
    assert.equal(settings.shortcuts.CopyText, "Delete");
    assert(!("futureAction" in settings.shortcuts));
    assert(!("futureSetting" in settings));
    assert.throws(() => normalizeJsonSettings({ indentSize: 999 }));
    const conflicting = normalizeJsonSettings({ shortcuts: { Save: "Alt+F" } });
    assert.equal(conflicting.shortcuts.Save, "Alt+F");
    assert.match(shortcutError("Save", "Alt+F", conflicting.shortcuts), /重复/);
    assert.match(shortcutError("FoldAll", "Alt+F4", settings.shortcuts), /保留/);
    // Launcher assignments are checked against live global settings rather than
    // reserving the default launcher combination after the user changes it.
    assert.equal(shortcutError("FoldAll", "Ctrl+Alt+Space", settings.shortcuts), null);
});
