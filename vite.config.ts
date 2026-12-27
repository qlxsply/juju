import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
    plugins: [react(), tailwindcss(), {
        name: "launcher-metadata",
        enforce: "pre",
        transform(source, id) {
            if (!id.endsWith("/manifest.json?launcher")) return;
            const { id: tool, title, defaultKey, aliases, order, icon, iconClass, settings, shortcutSettings } = JSON.parse(source);
            return `export default ${JSON.stringify({ id: tool, title, defaultKey, aliases, order, icon, iconClass, settings, shortcutSettings })}`;
        },
    }],
    clearScreen: false,
    build: {
        rolldownOptions: { input: ["index.html", "settings.html", "tool.html"] },
        sourcemap: process.env.juju_RELEASE_SOURCEMAP === "1" ? "hidden" : false,
    },
    resolve: {
        alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
        },
    },
    server: {
        strictPort: true,
        watch: { ignored: ["**/scripts/local/**", "**/src-tauri/target/**"] },
        warmup: { clientFiles: ["./src/main.tsx", "./src/app/App.tsx", "./src/styles.css"] },
    },
    optimizeDeps: { entries: ["index.html", "settings.html", "tool.html"] },
});
