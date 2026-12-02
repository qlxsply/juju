import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdateManifest } from "./create-update-manifest.mjs";

test("manifest binds the release version and signature to its installer", async () => {
    const root = await mkdtemp(join(tmpdir(), "juju-manifest-test-"));
    try {
        const installer = join(root, "juju_3.5.2_x64-setup.exe");
        await writeFile(installer, "installer");
        await writeFile(`${installer}.sig`, "signed-content\n");
        const manifest = await createUpdateManifest("juju_v3.5.2", installer, `${installer}.sig`);
        assert.equal(manifest.version, "3.5.2");
        assert.equal(manifest.platforms["windows-x86_64"].signature, "signed-content");
        assert.equal(manifest.platforms["windows-x86_64"].url, "https://github.com/qlxsply/juju/releases/download/juju_v3.5.2/juju_3.5.2_x64-setup.exe");
        await assert.rejects(createUpdateManifest("juju_v3.5.2", installer, join(root, "other.sig")));
        await writeFile(`${installer}.sig`, "");
        await assert.rejects(createUpdateManifest("juju_v3.5.2", installer, `${installer}.sig`));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
