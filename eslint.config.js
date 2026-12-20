import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
    {
        ignores: [
            "scripts/local/**",
            "dist",
            "coverage",
            "playwright-report",
            "test-results",
            "src-tauri/target",
            "src-tauri/gen",
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
            globals: {
                console: "readonly",
                document: "readonly",
                window: "readonly",
            },
            parserOptions: {
                ecmaFeatures: { jsx: true },
            },
        },
        plugins: {
            "react-hooks": reactHooks,
            "react-refresh": reactRefresh,
        },
        rules: {
            "no-undef": "off",
            ...reactHooks.configs.recommended.rules,
            "react-refresh/only-export-components": [
                "warn",
                { allowConstantExport: true },
            ],
        },
    },
    {
        files: ["src/app/App.tsx", "src/components/shell/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "./components/ui/*",
                                "../components/ui/*",
                                "@/components/ui/*",
                            ],
                            message:
                                "Use Ju public components instead of shadcn/ui primitives in pages.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/tools/*/**/*.{ts,tsx,js,mjs}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [{
                    group: ["@tauri-apps/*", "**/services/**", "@/services/**"],
                    message: "工具必须通过 src/sdk 使用宿主能力。",
                }],
            }],
        },
    },
    {
        files: ["*.js", "scripts/**/*.mjs"],
        languageOptions: {
            globals: {
                process: "readonly",
                URL: "readonly",
                console: "readonly",
            },
        },
    },
);
