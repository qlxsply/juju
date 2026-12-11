import { readFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";

test("launcher readiness is not blocked by the tool time provider or a failed settings read", async () => {
    const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
    assert.match(app, /export function App\(\)\s*\{\s*return <AppContent\s*\/>/);
    assert.match(app, /if \(view === "builtin" && builtin\)[\s\S]*?<TimeContextProvider>/);
    assert.match(app, /setLauncherSettingsError\(`读取应用设置失败：\$\{String\(error\)\}`\);\s*setLauncherSettingsLoaded\(true\)/);
    assert.match(app, /settingsError \? \[\] : orderedTools/);
});
