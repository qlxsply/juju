import "./styles.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ThemeProvider } from "./design-system/ThemeProvider";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { isExpectedDevtoolsDenial, preventWebviewF12 } from "./services/tauri/devtools";

export function logFrontendError(message: string, stack: string) {
    if (isTauri()) void invoke("log_frontend_error", { message, stack }).catch((error: unknown) => {
        console.error("无法记录前端错误", error);
    });
}

if (isTauri()) window.addEventListener("keydown", preventWebviewF12, true);

window.addEventListener("error", (event) => {
    logFrontendError(event.message, event.error instanceof Error ? event.error.stack ?? "" : "");
});
window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason;
    if (isTauri() && isExpectedDevtoolsDenial(reason)) {
        event.preventDefault();
        return;
    }
    logFrontendError(String(reason), reason instanceof Error ? reason.stack ?? "" : new Error().stack ?? "");
});

export function mount(content: React.ReactNode) {
    ReactDOM.createRoot(document.getElementById("root")!).render(
        <React.StrictMode>
            <ErrorBoundary>
                <ThemeProvider>
                    {content}
                </ThemeProvider>
            </ErrorBoundary>
        </React.StrictMode>,
    );
}
