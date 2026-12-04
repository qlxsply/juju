import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Launcher does not close on blur and retains explicit close paths", async () => {
    const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
    const settings = await readFile(new URL("../src/components/shell/SettingsPage.tsx", import.meta.url), "utf8");
    const rust = await readFile(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
    assert.doesNotMatch(app, /addEventListener\(["']blur["']/);
    assert.doesNotMatch(app, /settings\.autoHideLauncher/);
    assert.doesNotMatch(settings, /settings\.autoHideLauncher/);
    assert.match(app, /event\.key === "Escape" && isTauri\(\)/);
    assert.match(app, /await openToolWindow\(tool\);[\s\S]*?await hideMainWindow\(\)/);
    assert.match(rust, /if is_launcher\s*\{\s*show_main\(app\);/);
});
