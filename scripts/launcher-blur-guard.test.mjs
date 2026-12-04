import { test } from "node:test";
import assert from "node:assert/strict";
import { createLauncherBlurGuard } from "../src/tools/launcher-blur-guard.mjs";

test("tray click cancels blur whether it arrives before or after blur", () => {
    let now = 1000;
    let pending;
    let dismissed = 0;
    const guard = createLauncherBlurGuard({
        dismiss: () => dismissed++,
        now: () => now,
        schedule: (callback) => { pending = callback; return 1; },
        cancel: () => { pending = undefined; },
    });
    guard.blur();
    assert.ok(pending);
    guard.trayClick();
    assert.equal(pending, undefined);
    guard.blur();
    assert.equal(pending, undefined);
    now += 501;
    guard.blur();
    pending();
    assert.equal(dismissed, 1);
    guard.blur();
    guard.focus();
    assert.equal(pending, undefined);
    guard.dispose();
});
