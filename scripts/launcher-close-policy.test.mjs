import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Launcher does not close on blur and retains explicit close paths", async () => {
    const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
    const settings = await readFile(new URL("../src/components/shell/SettingsPage.tsx", import.meta.url), "utf8");
    const rust = await readFile(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
    const declarations = JSON.parse(await readFile(new URL("../src/app/config-declarations.json", import.meta.url), "utf8"));
    assert.doesNotMatch(app, /addEventListener\(["']blur["']/);
    assert.doesNotMatch(app, /settings\.autoHideLauncher/);
    assert.doesNotMatch(settings, /settings\.autoHideLauncher/);
    assert.equal(declarations.find(entry => entry.id === "hideLauncher").default, "Escape");
    assert.match(app, /configDefault\(appDeclarations, "hideLauncher", "string", "shortcut"\)[\s\S]*?void hideMainWindow\(\)/);
    assert.match(app, /await openToolWindow\(tool\);[\s\S]*?await hideMainWindow\(\)/);
    assert.match(rust, /if let Owner::Tool\(tool\) = owner\.clone\(\)[\s\S]*?else \{ show_main\(app\);/);
});
