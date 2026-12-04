import { test } from "node:test";
import assert from "node:assert/strict";
import { WindowReadiness } from "../src/services/window-readiness.ts";

test("readiness works regardless of subscriber ordering and stale cleanup", () => {
    const readiness = new WindowReadiness();
    const removeOld = readiness.mark("settings-navigation");
    assert.equal(readiness.has("settings-navigation"), true);
    let signals = 0;
    const unsubscribe = readiness.subscribe(() => { signals++; });
    const removeNew = readiness.mark("settings-navigation");
    assert.equal(signals, 1);
    removeOld();
    assert.equal(readiness.has("settings-navigation"), true);
    removeNew();
    assert.equal(readiness.has("settings-navigation"), false);
    unsubscribe();
    readiness.mark("settings-navigation");
    assert.equal(signals, 1);
});
