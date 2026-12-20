import * as desktop from "../../services/tauri/windows";
import { isDesktop } from "../../services/tauri/environment";
import * as preview from "../../services/browser/windows";
import { toolCloseCoordinator } from "./tool-close";

export { previewStore, openPreview } from "../../services/browser/windows";
export type { TimeContext } from "../../services/desktop";
export { isDesktop };
export const windowKey = () => new URLSearchParams(window.location.search).get("key") ?? "";
export const openSettingsWindow = async (section?: string) =>
    isDesktop() ? desktop.openSettingsWindow(section) : preview.openSettingsWindow(section);

export async function closeCurrentToolWindow() {
    if (!await toolCloseCoordinator.prepare("window")) return;
    if (isDesktop()) return desktop.closeCurrentToolWindow();
    window.close();
}

export const onAppEvent = (event: string, notify: () => void) =>
    isDesktop() ? desktop.onAppEvent(event, notify) : preview.subscribe(window, event, notify);
export const onWindowEvent = (event: string, notify: () => void) =>
    isDesktop() ? desktop.onWindowEvent(event, notify) : preview.subscribe(window, event, notify);
export async function onFocusChanged(notify: (focused: boolean) => void) {
    if (isDesktop()) return desktop.onFocusChanged(notify);
    const focus = await preview.subscribe(window, "focus", () => notify(true));
    const blur = await preview.subscribe(window, "blur", () => notify(false));
    return () => { focus(); blur(); };
}
export async function focusToolWindow() {
    if (isDesktop()) return desktop.focusToolWindow();
    window.focus();
}
