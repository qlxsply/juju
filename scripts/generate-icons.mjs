import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const generate = (...args) => execFileSync(process.execPath, [cli, "icon", ...args], { cwd: root, stdio: "inherit" });

generate("assets/icon-sources/juju.png", "-o", "src-tauri/icons");
generate("assets/icon-sources/juju-dev.png", "-o", "src-tauri/icons/dev");
for (const name of ["json", "toto", "mysql"]) {
    generate(`assets/icon-sources/${name}.png`, "-o", `src/assets/icons/${name}`, "-p", "64");
}
generate("assets/icon-sources/design.png", "-o", "src/assets/icons/design", "-p", "64", "--fit", "contain");
mkdirSync(path.join(root, "src/assets/icons"), { recursive: true });
copyFileSync(path.join(root, "src-tauri/icons/64x64.png"), path.join(root, "src/assets/icons/juju.png"));
