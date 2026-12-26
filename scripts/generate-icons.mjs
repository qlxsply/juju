import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { checkIconSources } from "./icon-sources.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const generate = (...args) => execFileSync(process.execPath, [cli, "icon", ...args], { cwd: root, stdio: "inherit" });

const metrics = checkIconSources(path.join(root, "assets/icon-sources"));
if (!process.argv.includes("--check")) {
    const output = path.join(root, "src/assets/icons");
    mkdirSync(output, { recursive: true });
    generate("assets/icon-sources/juju.png", "-o", "src-tauri/icons");
    generate("assets/icon-sources/juju-dev.png", "-o", "src-tauri/icons/dev");
    copyFileSync(path.join(root, "src-tauri/icons/64x64.png"), path.join(output, "juju.png"));
    for (const name of Object.keys(metrics)) {
        if (name === "juju" || name === "juju-dev") continue;
        generate(`assets/icon-sources/${name}.png`, "-o", `src/assets/icons/${name}`, "-p", "64", "-p", "128");
    }
    writeFileSync(path.join(output, "metrics.json"), JSON.stringify(metrics, null, 2) + "\n");
}
