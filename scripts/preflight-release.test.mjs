import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

test("preflight refuses a mismatched driver or missing HEAD helpers before building", { skip: process.platform !== "win32" }, () => {
    const root = mkdtempSync(join(tmpdir(), "juju-preflight-guard-test-"));
    const scripts = join(root, "scripts");
    mkdirSync(scripts);
    const driver = join(scripts, "preflight-release.ps1");
    copyFileSync(fileURLToPath(new URL("./preflight-release.ps1", import.meta.url)), driver);
    writeFileSync(join(scripts, "release-version.mjs"), "console.log('3.0.1');\n");
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    const run = () => spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", driver, "juju_v3.0.1"], {
        cwd: root, encoding: "utf8", timeout: 15000,
    });
    try {
        git("init");
        git("add", "scripts");
        git("-c", "user.name=Preflight Test", "-c", "user.email=test@example.invalid", "commit", "-m", "test");
        const missing = run();
        assert.equal(missing.status, 1);
        assert.match(`${missing.stdout}\n${missing.stderr}`, /scripts\/tauri-empty-password\.mjs/);
        assert.doesNotMatch(missing.stdout, /\[1\/7\]/);

        appendFileSync(driver, "\n# uncommitted change\n");
        const modified = run();
        assert.equal(modified.status, 1);
        assert.match(`${modified.stdout}\n${modified.stderr}`, /HEAD/);
        assert.doesNotMatch(modified.stdout, /\[1\/7\]/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
