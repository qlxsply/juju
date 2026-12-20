import windowSizes from "../../app/window-sizes.json" with { type: "json" };

export function openSettingsWindow(section?: string) {
    const query = section ? `&section=${encodeURIComponent(section)}` : "";
    const { width, height } = windowSizes.settings;
    window.open(`/?window=settings${query}`, "juju-settings", `width=${width},height=${height}`);
}

export const previewStore = {
    get: (key: string) => localStorage.getItem(key),
    set: (key: string, value: string) => localStorage.setItem(key, value),
};

export function openPreview(tool: string, view: string, width: number, height: number) {
    window.open(`/?${new URLSearchParams({ builtin: tool, view })}`, `juju-${tool}-${view}`, `width=${width},height=${height}`);
}

export async function subscribe(target: EventTarget, event: string, notify: () => void) {
    target.addEventListener(event, notify);
    return () => target.removeEventListener(event, notify);
}
