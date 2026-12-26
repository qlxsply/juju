import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appIcons, inspectIconSources, requiredIconSources } from "./icon-sources.mjs";
import { changedOutputs, publishOutputs } from "./icon-output.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = join(root, "node_modules/@tauri-apps/cli/tauri.js");
const native = "src-tauri/icons";
const frontend = "src/assets/icons";

function generate(staging, metrics) {
    const render = (name, output, ...args) => execFileSync(process.execPath, [
        cli, "icon", `assets/icon-sources/${name}.png`, "-o", join(staging, output), ...args,
    ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    render("juju", native);
    render("juju-dev", `${native}/dev`);
    mkdirSync(join(staging, frontend), { recursive: true });
    copyFileSync(join(staging, native, "64x64.png"), join(staging, frontend, "juju.png"));
    const outputs = [
        ...["32x32.png", "128x128.png", "128x128@2x.png", "icon.ico", "icon.icns",
            "dev/64x64.png", "dev/128x128.png", "dev/icon.ico"].map(file => `${native}/${file}`),
        `${frontend}/juju.png`,
    ];
    for (const name of Object.keys(metrics)) {
        if (appIcons.includes(name)) continue;
        const output = `${frontend}/${name}`;
        render(name, output, "-p", "64", "-p", "128");
        outputs.push(`${output}/64x64.png`, `${output}/128x128.png`);
    }
    writeFileSync(join(staging, frontend, "metrics.json"), JSON.stringify(metrics, null, 2) + "\n");
    return [...outputs, `${frontend}/metrics.json`];
}

function processIcons(checkOnly) {
    const { metrics, errors, warnings } = inspectIconSources(join(root, "assets/icon-sources"), requiredIconSources(root));
    for (const [name, { width, height, coverage }] of Object.entries(metrics)) {
        console.log(`${name}.png: ${width} × ${height} px，像素占比 ${(coverage * 100).toFixed(2)}%`);
    }
    for (const warning of warnings) console.warn(warning);
    if (errors.length) throw new Error(errors.join("\n"));
    for (const entry of readdirSync(join(root, frontend), { withFileTypes: true })) {
        if (entry.isDirectory() && !Object.hasOwn(metrics, entry.name)) {
            console.warn(`未找到对应原稿，请人工核对可能残留的目录：${frontend}/${entry.name}`);
        }
    }
    const staging = mkdtempSync(join(root, ".juju-icons-"));
    let keepBackup = false;
    try {
        const changed = changedOutputs(root, staging, generate(staging, metrics));
        if (checkOnly && changed.length) throw new Error(`派生资源缺失或过期，请运行 pnpm icons:generate：\n${changed.join("\n")}`);
        if (!checkOnly) publishOutputs(root, staging, changed);
    } catch (error) {
        keepBackup = error instanceof AggregateError;
        throw error;
    } finally {
        if (!keepBackup) rmSync(staging, { recursive: true, force: true });
    }
}

processIcons(process.argv.includes("--check"));
