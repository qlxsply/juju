import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolCloseCoordinator } from "../src/services/tool-close.ts";

test("defaults to allowing close and respects the registered reason", async () => {
    const coordinator = new ToolCloseCoordinator();
    assert.equal(coordinator.hasGuards(), false);
    assert.equal(await coordinator.prepare("exit"), true);
    const seen = [];
    coordinator.register("tool", (reason) => { seen.push(reason); return true; });
    assert.equal(coordinator.hasGuards(), true);
    assert.equal(await coordinator.prepare("disable"), true);
    assert.deepEqual(seen, ["disable"]);
});

test("stops at a veto or error and safely unregisters a replaced guard", async () => {
    const coordinator = new ToolCloseCoordinator();
    const remove = coordinator.register("first", () => true);
    coordinator.register("first", () => false);
    remove();
    coordinator.register("second", () => { throw new Error("must not run"); });
    assert.equal(await coordinator.prepare("exit"), false);
    coordinator.register("first", () => true);
    await assert.rejects(coordinator.prepare("exit"), /must not run/);
});
