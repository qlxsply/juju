import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Both signed builds receive the complete production overlay from prepare-release-config.
const config = process.env.JUJU_RELEASE_CONFIG;
const env = { ...process.env };
if (env.CI === "true" && !config) throw new Error("CI 发布构建缺少签名配置。");
if (config) {
    if (!env.TAURI_SIGNING_PRIVATE_KEY?.trim()) throw new Error("签名构建缺少签名私钥。");
    // Windows PowerShell 5 removes empty environment variables.
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";
    env.juju_RELEASE_SOURCEMAP = "1";
}

const cli = fileURLToPath(new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
const result = spawnSync(process.execPath, [
    cli, "build", "--target", "x86_64-pc-windows-msvc", "--bundles", "nsis",
    "--config", config || "src-tauri/tauri.release.conf.json",
], { stdio: "inherit", env });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
