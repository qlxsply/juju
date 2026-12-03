import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("temporary key signs without a password prompt", () => {
    const directory = mkdtempSync(join(tmpdir(), "juju-signing-test-"));
    const key = join(directory, "test.key");
    const probe = join(directory, "probe");
    const cli = fileURLToPath(new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
    const wrapper = fileURLToPath(new URL("./tauri-empty-password.mjs", import.meta.url));
    try {
        const env = { ...process.env, CI: "true" };
        delete env.TAURI_SIGNING_PRIVATE_KEY;
        delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
        delete env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
        const generated = spawnSync(process.execPath, [cli, "signer", "generate", "--ci", "--write-keys", key], {
            env, encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"],
        });
        assert.equal(generated.status, 0, generated.stderr);
        writeFileSync(probe, "signing test");
        const signed = spawnSync(process.execPath, [wrapper, "signer", "sign", "--app-version", "1.2.3", probe], {
            env: { ...env, TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "ignored" },
            encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"],
        });
        assert.equal(signed.status, 0, signed.stderr);
        assert.ok(existsSync(`${probe}.sig`));
        assert.doesNotMatch(`${signed.stdout}\n${signed.stderr}`, /Password:/i);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
