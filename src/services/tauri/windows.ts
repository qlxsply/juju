import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "./invoke";

export const openSettingsWindow = (section?: string) =>
    invoke<void>("open_settings_window_command", { section: section ?? null });

export function closeCurrentToolWindow() {
    const instance = new URLSearchParams(window.location.search).get("instance");
    return invoke<void>("close_window_command", { label: getCurrentWindow().label, instance });
}

export const onAppEvent = (event: string, notify: () => void) => listen(event, notify);
export const onWindowEvent = (event: string, notify: () => void) => getCurrentWindow().listen(event, notify);
export const onFocusChanged = (notify: (focused: boolean) => void) =>
    getCurrentWindow().onFocusChanged(({ payload }) => notify(payload));

export async function focusToolWindow() {
    const current = getCurrentWindow();
    await current.show();
    await current.unminimize();
    await current.setFocus();
}
