import "./styles.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./app/App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ThemeProvider } from "./design-system/ThemeProvider";
import { invoke, isTauri } from "@tauri-apps/api/core";

export function logFrontendError(message: string, stack: string) {
    if (isTauri()) void invoke("log_frontend_error", { message, stack }).catch((error: unknown) => {
        console.error("无法记录前端错误", error);
    });
}

window.addEventListener("error", (event) => {
    logFrontendError(event.message, event.error instanceof Error ? event.error.stack ?? "" : "");
});
window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason;
    logFrontendError(String(reason), reason instanceof Error ? reason.stack ?? "" : new Error().stack ?? "");
});

ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <ErrorBoundary>
            <ThemeProvider>
                <App />
            </ThemeProvider>
        </ErrorBoundary>
    </React.StrictMode>,
);
