import { test } from "node:test";
import assert from "node:assert/strict";
import { blockEditorShortcut } from "../src/tools/json/editor-shortcuts.ts";

const key = (key, modifiers = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, ...modifiers });

test("editor allows explicitly supported combinations and custom commands", () => {
    assert.equal(blockEditorShortcut(key("z", { ctrlKey: true }), []), false);
    assert.equal(blockEditorShortcut(key("F3", { shiftKey: true }), []), false);
    assert.equal(blockEditorShortcut(key("q", { altKey: true }), ["Alt+Q"]), false);
    assert.equal(blockEditorShortcut(key("p", { ctrlKey: true }), []), true);
});

test("editor preserves typing, composition and navigation", () => {
    assert.equal(blockEditorShortcut(key("a"), []), false);
    assert.equal(blockEditorShortcut(key("ArrowLeft", { ctrlKey: true, shiftKey: true }), []), false);
    assert.equal(blockEditorShortcut(key("q", { ctrlKey: true, altKey: true, isComposing: true }), []), false);
});
