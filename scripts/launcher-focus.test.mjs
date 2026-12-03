import { test } from "node:test";
import assert from "node:assert/strict";
import { launcherTabWrapIndex } from "../src/tools/launcher-focus.mjs";

test("Tab wraps from the last tool to settings and Shift+Tab wraps back", () => {
    assert.equal(launcherTabWrapIndex(7, 6, false), 0);
    assert.equal(launcherTabWrapIndex(7, 0, true), 6);
    assert.equal(launcherTabWrapIndex(7, 3, false), null);
    assert.equal(launcherTabWrapIndex(7, 3, true), null);
    assert.equal(launcherTabWrapIndex(1, 0, false), 0);
    assert.equal(launcherTabWrapIndex(1, 0, true), 0);
    assert.equal(launcherTabWrapIndex(0, -1, false), null);
    assert.equal(launcherTabWrapIndex(7, -1, true), 6);
    assert.equal(launcherTabWrapIndex(7, -1, false), 0);
});
