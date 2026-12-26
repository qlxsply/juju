export function preventWebviewF12(event: KeyboardEvent) {
    if (event.key === "F12" && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
    }
}

export function isExpectedDevtoolsDenial(reason: unknown): boolean {
    return typeof reason === "string"
        && reason.startsWith("webview.internal_toggle_devtools explicitly denied on origin local")
        && reason.includes("capability: windows-devtools, permission: deny-internal-toggle-devtools");
}
