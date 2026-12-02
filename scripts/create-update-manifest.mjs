import { readFile, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseReleaseTag } from "./release-version.mjs";

export async function createUpdateManifest(tag, installerPath, signaturePath) {
    const version = parseReleaseTag(tag);
    const filename = basename(installerPath);
    if (filename !== `juju_${version}_x64-setup.exe`) {
        throw new Error("更新包文件名必须与发布版本一致。");
    }
    if (!(await stat(installerPath)).isFile() || (await stat(installerPath)).size === 0) {
        throw new Error("更新安装包不存在或为空。");
    }
    if (signaturePath !== `${installerPath}.sig`) {
        throw new Error("签名文件必须与安装包对应。");
    }
    const signature = (await readFile(signaturePath, "utf8")).trim();
    if (!signature) throw new Error("更新签名为空。");
    return {
        version,
        platforms: {
            "windows-x86_64": {
                signature,
                url: `https://github.com/qlxsply/juju/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`,
            },
        },
    };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    try {
        if (process.env.CI !== "true") throw new Error("发布清单只能在 CI 中生成。");
        const [tag, installer, signature, output] = process.argv.slice(2);
        if (!tag || !installer || !signature || !output) throw new Error("缺少发布清单参数。");
        const manifest = await createUpdateManifest(tag, installer, signature);
        await writeFile(output, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
