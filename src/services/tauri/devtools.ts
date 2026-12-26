export function preventWebviewF12(event: KeyboardEvent) {
    if (event.key === "F12" && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
    }
}

const debugDevtoolsDenial = "webview.internal_toggle_devtools explicitly denied on origin local\n\n"
    + "referenced by: capability: windows-devtools, permission: deny-internal-toggle-devtools";
const releaseDevtoolsDenial = "Command plugin:webview|internal_toggle_devtools not allowed by ACL";

export function isExpectedDevtoolsDenial(reason: unknown): boolean {
    return reason === debugDevtoolsDenial || reason === releaseDevtoolsDenial;
}
