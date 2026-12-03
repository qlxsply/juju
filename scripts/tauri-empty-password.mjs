// Windows PowerShell 5 removes an environment variable assigned an empty
// string. Set it in Node's child-process environment instead so Tauri sees an
// explicitly empty password rather than prompting for one.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" },
});
if (result.error) {
    console.error(`无法启动 Tauri CLI：${result.error.message}`);
}
process.exitCode = result.status ?? 1;
