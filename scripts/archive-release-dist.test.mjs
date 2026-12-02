import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("archives the exact frontend build and removes maps only from embedded assets", async () => {
    const root = await mkdtemp(join(tmpdir(), "juju-archive-test-"));
    try {
        await mkdir(join(root, "dist", "assets"), { recursive: true });
        await writeFile(join(root, "dist", "assets", "app.js"), "compiled");
        await writeFile(join(root, "dist", "assets", "app.js.map"), "mapping");
        execFileSync(process.execPath, [fileURLToPath(new URL("./archive-release-dist.mjs", import.meta.url))], {
            cwd: root,
            env: { ...process.env, CI: "true", juju_RELEASE_SOURCEMAP: "1" },
        });
        assert.equal(await readFile(join(root, "artifacts", "frontend-dist", "assets", "app.js.map"), "utf8"), "mapping");
        assert.equal(await readFile(join(root, "dist", "assets", "app.js"), "utf8"), "compiled");
        await assert.rejects(stat(join(root, "dist", "assets", "app.js.map")), { code: "ENOENT" });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
