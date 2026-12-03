import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeInstallerName } from "./normalize-installer-name.mjs";

test("normalizes installer and signature to the existing release asset names", async () => {
    const root = await mkdtemp(join(tmpdir(), "juju-installer-name-"));
    try {
        await writeFile(join(root, "JuJu_3.5.2_x64-setup.exe"), "installer");
        await writeFile(join(root, "JuJu_3.5.2_x64-setup.exe.sig"), "signature");
        await normalizeInstallerName(root, "juju_v3.5.2");
        assert.deepEqual((await readdir(root)).sort(), ["juju_3.5.2_x64-setup.exe", "juju_3.5.2_x64-setup.exe.sig"]);
        await normalizeInstallerName(root, "juju_v3.5.2");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
