import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalShortcut } from "../src/components/shell/shortcut-utils.ts";

test("shortcut comparison handles modifier order, whitespace and aliases", () => {
    assert.equal(canonicalShortcut("Ctrl + Alt + J"), canonicalShortcut("alt+control+j"));
    assert.equal(canonicalShortcut("Win + Shift + Z"), canonicalShortcut("shift+super+z"));
    assert.notEqual(canonicalShortcut("Ctrl + J"), canonicalShortcut("Alt + J"));
    assert.equal(canonicalShortcut("None"), "none");
});
