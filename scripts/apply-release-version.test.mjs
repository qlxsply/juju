import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyReleaseVersion } from "./apply-release-version.mjs";

test("tag version updates all four build inputs in a disposable checkout", async () => {
    const root = await mkdtemp(join(tmpdir(), "juju-version-test-"));
    try {
        await mkdir(join(root, "src-tauri"));
        const files = {
            "package.json": '{\n  "version": "0.1.0"\n}\n',
            "src-tauri/tauri.conf.json": '{\n  "version": "0.1.0"\n}\n',
            "src-tauri/Cargo.toml": '[package]\nname = "juju-desktop"\nversion = "0.1.0"\n[dependencies]\n',
            "src-tauri/Cargo.lock": '[[package]]\nname = "juju-desktop"\nversion = "0.1.0"\n',
        };
        for (const [path, contents] of Object.entries(files)) await writeFile(join(root, path), contents);
        assert.equal(await applyReleaseVersion(root, "juju_v3.5.2"), "3.5.2");
        for (const path of Object.keys(files)) {
            assert.match(await readFile(join(root, path), "utf8"), /3\.5\.2/);
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
