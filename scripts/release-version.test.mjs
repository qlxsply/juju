import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReleaseTag } from "./release-version.mjs";

test("release tags map to stable versions", () => {
    assert.equal(parseReleaseTag("juju_v3.5.2"), "3.5.2");
    assert.equal(parseReleaseTag("juju_v0.0.0"), "0.0.0");
});

test("rejects invalid tags and noncanonical numeric versions", () => {
    for (const tag of [
        "", "v3.5.2", "juju_v03.5.2", "juju_v3.05.2", "juju_v3.5.02",
        "juju_v3.5", "juju_v3.5.2-beta", "juju_v3.5.2+build", "juju_v3.5.2\n",
    ]) {
        assert.throws(() => parseReleaseTag(tag), tag);
    }
});
