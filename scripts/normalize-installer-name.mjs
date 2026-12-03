import { readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { parseReleaseTag } from "./release-version.mjs";

// The updater URL and published asset name remain lower-case even though
// Tauri's display product name is JuJu.
export async function normalizeInstallerName(directory, tag) {
    const version = parseReleaseTag(tag);
    for (const suffix of [".exe", ".exe.sig"]) {
        const target = `juju_${version}_x64-setup${suffix}`;
        const names = await readdir(directory);
        const candidates = names.filter((name) => name.toLowerCase() === target.toLowerCase());
        if (candidates.length !== 1) throw new Error(`找不到唯一的安装包或签名：${target}`);
        if (candidates[0] === target) continue;
        const temporary = join(directory, `.juju-normalize-${randomUUID()}${suffix}`);
        await rename(join(directory, candidates[0]), temporary);
        try {
            await rename(temporary, join(directory, target));
        } catch (error) {
            await rename(temporary, join(directory, candidates[0]));
            throw error;
        }
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const [, , directory, tag] = process.argv;
    if (!directory || !tag) throw new Error("缺少安装包目录或发布标签。");
    await normalizeInstallerName(directory, tag);
}
