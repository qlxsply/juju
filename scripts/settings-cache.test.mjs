import assert from "node:assert/strict";
import test from "node:test";
import { createSettingsCache } from "../src/sdk/settings-cache.ts";

function deferred() {
    let resolve, reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
}

test("preloads once, keeps the previous value while refreshing, and reports failures", async () => {
    const first = deferred();
    const second = deferred();
    const third = deferred();
    const requests = [first, second, third];
    const cache = createSettingsCache(() => requests.shift().promise);
    const a = cache.refresh();
    assert.equal(cache.refresh(), a);
    first.resolve({ value: 1 });
    await a;
    assert.deepEqual(cache.getSnapshot(), { value: { value: 1 }, error: null, loading: false });
    const b = cache.refresh();
    assert.deepEqual(cache.getSnapshot(), { value: { value: 1 }, error: null, loading: true });
    second.reject(new Error("offline"));
    await b;
    assert.deepEqual(cache.getSnapshot(), { value: { value: 1 }, error: "Error: offline", loading: false });
    const c = cache.refresh();
    third.resolve({ value: 2 });
    await c;
    assert.deepEqual(cache.getSnapshot(), { value: { value: 2 }, error: null, loading: false });
});

test("a late refresh cannot overwrite a successful save", async () => {
    const request = deferred();
    const cache = createSettingsCache(() => request.promise);
    const pending = cache.refresh();
    cache.set({ value: "saved" });
    request.resolve({ value: "old" });
    await pending;
    assert.deepEqual(cache.getSnapshot(), { value: { value: "saved" }, error: null, loading: false });
});
