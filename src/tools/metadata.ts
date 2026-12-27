import type { BuiltinManifest } from "./builtins";

type LauncherTool = Pick<BuiltinManifest, "id" | "title" | "defaultKey" | "aliases" | "order" | "icon" | "iconClass" | "settings" | "shortcutSettings">;
const manifests = import.meta.glob<LauncherTool>("./*/manifest.json", { eager: true, query: "?launcher", import: "default" });
const icons = import.meta.glob<string>("/src/{assets/icons,tools}/**/*.{png,svg,ico}", {
    eager: true, query: "?url", import: "default",
});

export const launcherTools = Object.values(manifests)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map(tool => {
        const iconPath = new URL(tool.icon, `https://builtin.invalid/src/tools/${tool.id}/`).pathname;
        return { ...tool, iconPath, icon: icons[iconPath] };
    });
