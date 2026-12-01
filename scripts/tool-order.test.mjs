import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcileToolOrder, updateToolOrder } from "../src/tools/tool-order.ts";

const tools = [{ id: "a" }, { id: "b" }, { id: "c" }];
const ids = (items) => items.map((item) => item.id);

test("uses registered order for older settings and appends newly added tools", () => {
    assert.deepEqual(ids(reconcileToolOrder(tools, [])), ["a", "b", "c"]);
    assert.deepEqual(ids(reconcileToolOrder(tools, ["b", "unknown", "b", "a"])), ["b", "a", "c"]);
});

test("reordering keeps absent tools and removes duplicate saved IDs", () => {
    const saved = updateToolOrder(["a", "missing", "b", "b"], ["c", "b", "a"]);
    assert.deepEqual(saved, ["c", "missing", "b", "a"]);
    assert.deepEqual(ids(reconcileToolOrder(tools, saved)), ["c", "b", "a"]);
});
