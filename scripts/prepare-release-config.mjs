import { readFile, writeFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function validatePublicKey(value) {
    const key = value.trim();
    if (!key || !/^[A-Za-z0-9+/]+={0,2}$/.test(key) || Buffer.from(key, "base64").toString("base64") !== key) {
        throw new Error("juju.key.pub 必须包含完整的 Tauri base64 公钥。");
    }
    const lines = Buffer.from(key, "base64").toString("utf8").trim().split(/\r?\n/);
    const payload = lines[1] ?? "";
    if (lines.length !== 2 || !lines[0].startsWith("untrusted comment: ")
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)
        || Buffer.from(payload, "base64").toString("base64") !== payload
        || Buffer.from(payload, "base64").length !== 42) {
        throw new Error("juju.key.pub 不是有效的 minisign 公钥。");
    }
    return key;
}

export async function prepareReleaseConfig(root, output) {
    const [rawKey, rawConfig] = await Promise.all([
        readFile(join(root, "juju.key.pub"), "utf8"),
        readFile(join(root, "src-tauri", "tauri.release.conf.json"), "utf8"),
    ]);
    const config = JSON.parse(rawConfig);
    config.bundle.createUpdaterArtifacts = true;
    const key = validatePublicKey(rawKey);
    config.plugins ??= {};
    config.plugins.updater = { ...config.plugins.updater, pubkey: key };
    await writeFile(output, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx" });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    try {
        if (process.env.CI !== "true") throw new Error("此脚本只能在 CI 中运行。");
        if (!process.argv[2]) throw new Error("缺少生成配置文件的路径。");
        await prepareReleaseConfig(process.cwd(), process.argv[2]);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
