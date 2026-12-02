import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseReleaseTag } from "./release-version.mjs";

function replaceExactlyOnce(text, expression, version, name) {
    const matches = [...text.matchAll(expression)];
    if (matches.length !== 1) throw new Error(`${name} 版本位置不唯一或不存在。`);
    return text.replace(expression, (_match, before, after) => `${before}${version}${after}`);
}

// Run only in a disposable CI checkout, never in a developer's working tree.
export async function applyReleaseVersion(root, tag) {
    const version = parseReleaseTag(tag);
    const paths = ["package.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];
    const [pkg, tauri, cargo, lock] = await Promise.all(paths.map((path) => readFile(join(root, path), "utf8")));
    const jsonVersion = /^(\s*"version"\s*:\s*")[^"]+(")/gm;
    const updated = [
        replaceExactlyOnce(pkg, jsonVersion, version, paths[0]),
        replaceExactlyOnce(tauri, jsonVersion, version, paths[1]),
        replaceExactlyOnce(cargo, /^(\[package\][\s\S]*?^\s*version\s*=\s*")[^"]+(")/gm, version, paths[2]),
        replaceExactlyOnce(lock, /^(\[\[package\]\]\r?\nname = "juju-desktop"\r?\nversion = ")[^"]+(")/gm, version, paths[3]),
    ];
    for (let i = 0; i < paths.length; i++) {
        await writeFile(join(root, paths[i]), updated[i]);
    }
    return version;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    if (process.env.CI !== "true") {
        console.error("此脚本只能在可丢弃的 CI 工作目录中运行。");
        process.exitCode = 1;
    } else {
        try {
            console.log(await applyReleaseVersion(process.cwd(), process.argv[2] ?? ""));
        } catch (error) {
            console.error(error.message);
            process.exitCode = 1;
        }
    }
}
