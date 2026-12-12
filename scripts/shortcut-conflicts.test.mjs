import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalShortcut, findShortcutConflicts, shortcutIsEnabled } from "../src/sdk/shortcuts.ts";
import { defaultTotoToolSettings, normalizeSettings } from "../src/tools/toto/model.ts";
import { defaultShortcuts, normalizeJsonSettings } from "../src/tools/json/preferences.ts";
import { monacoShortcuts } from "../src/tools/json/editor-shortcuts.ts";
import { readFileSync } from "node:fs";

const entry = (id, scope, owner, value, contexts) => ({ id, scope, owner, label: id, value, contexts });

test("global duplicates all become inactive", () => {
    const entries = ["a", "b", "c"].map(id => entry(id, "global", id, "Ctrl+Alt+Q"));
    const conflicts = findShortcutConflicts(entries);
    for (const item of entries) {
        assert.equal(shortcutIsEnabled(conflicts, item.id), false);
        assert.equal(conflicts.get(item.id).length, 2);
    }
});

test("global and window collisions disable only the global entry", () => {
    const conflicts = findShortcutConflicts([
        entry("global", "global", "json", "Alt+Q"),
        entry("json-fold", "window", "json", "alt + q", ["editor"]),
        entry("toto-history", "window", "toto", "ALT+Q", ["main"]),
    ]);
    assert.equal(shortcutIsEnabled(conflicts, "global"), false);
    assert.equal(shortcutIsEnabled(conflicts, "json-fold"), true);
    assert.equal(shortcutIsEnabled(conflicts, "toto-history"), true);
    assert.equal(conflicts.get("global").length, 2);
});

test("window collisions apply only within the same tool and overlapping context", () => {
    const conflicts = findShortcutConflicts([
        entry("a", "window", "json", "Alt+Q", ["editor"]),
        entry("b", "window", "json", "Alt+Q", ["editor", "list"]),
        entry("c", "window", "json", "Alt+Q", ["dialog"]),
        entry("d", "window", "toto", "Alt+Q", ["editor"]),
    ]);
    assert.equal(shortcutIsEnabled(conflicts, "a"), false);
    assert.equal(shortcutIsEnabled(conflicts, "b"), false);
    assert.equal(shortcutIsEnabled(conflicts, "c"), true);
    assert.equal(shortcutIsEnabled(conflicts, "d"), true);
});

test("empty shortcuts are ignored and aliases compare consistently", () => {
    assert.equal(canonicalShortcut("Control + WIN + Q"), canonicalShortcut("super+ctrl+q"));
    assert.equal(canonicalShortcut("Esc"), canonicalShortcut("Escape"));
    assert.equal(findShortcutConflicts([
        entry("a", "global", "a", "None"),
        entry("b", "global", "b", ""),
    ]).size, 0);
});

test("existing duplicate window settings can be read without overwriting them", () => {
    const toto = normalizeSettings({ shortcut_history: "Alt+Q", shortcut_refresh: "Alt+Q" });
    assert.equal(toto.shortcut_history, "Alt+Q");
    assert.equal(toto.shortcut_refresh, "Alt+Q");
    const json = normalizeJsonSettings({ shortcuts: { Save: "Alt+S", Format: "Alt+S" } });
    assert.equal(json.shortcuts.Save, "Alt+S");
    assert.equal(json.shortcuts.Format, "Alt+S");
});

test("tool declarations match shortcut defaults and supported Monaco keys", () => {
    const json = JSON.parse(readFileSync(new URL("../src/tools/json/manifest.json", import.meta.url), "utf8")).shortcutSources[0];
    for (const [name, value] of Object.entries(defaultShortcuts)) assert.equal(json.defaults[name], value);
    for (const { value, id } of monacoShortcuts) assert.equal(json.fixedDeclarations[value].id, id);
    const toto = JSON.parse(readFileSync(new URL("../src/tools/toto/manifest.json", import.meta.url), "utf8")).shortcutSources[0];
    for (const [name, value] of Object.entries(defaultTotoToolSettings).filter(([key]) => key.startsWith("shortcut_"))) {
        assert.equal(toto.defaults[name], value);
    }
});
