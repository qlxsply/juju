import { test } from "node:test";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareReleaseConfig, validatePublicKey } from "./prepare-release-config.mjs";

test("release config uses the checked-in public key and keeps updater artifacts enabled", async () => {
    const output = join(await mkdtemp(join(tmpdir(), "juju-release-config-")), "config.json");
    await prepareReleaseConfig(process.cwd(), output);
    const config = JSON.parse(await readFile(output, "utf8"));
    assert.equal(config.plugins.updater.pubkey, (await readFile("juju.key.pub", "utf8")).trim());
    assert.equal(config.bundle.createUpdaterArtifacts, true);
});

test("rejects empty, truncated, and non-minisign public keys", () => {
    for (const key of ["", "bad!", Buffer.from("missing comment\nnot-a-key").toString("base64")]) {
        assert.throws(() => validatePublicKey(key));
    }
});
