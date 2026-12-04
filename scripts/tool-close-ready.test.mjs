import { test } from "node:test";
import assert from "node:assert/strict";
import { ToolCloseCoordinator } from "../src/services/tool-close.ts";

test("guard registration notifies readiness subscribers and preserves close checks", async () => {
    const coordinator = new ToolCloseCoordinator();
    let notifications = 0;
    const unsubscribe = coordinator.subscribe(() => { notifications++; });
    assert.equal(coordinator.hasGuards(), false);
    const unregister = coordinator.register("json", () => false);
    assert.equal(notifications, 1);
    assert.equal(coordinator.hasGuards(), true);
    assert.equal(await coordinator.prepare("exit"), false);
    unregister();
    assert.equal(coordinator.hasGuards(), false);
    unsubscribe();
    coordinator.register("json", () => true);
    assert.equal(notifications, 1);
    assert.equal(await coordinator.prepare("window"), true);
});
