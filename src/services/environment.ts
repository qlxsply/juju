import standardIcon from "../assets/icons/juju.png";
import developmentIcon from "../../src-tauri/icons/dev/64x64.png";

declare global {
    interface Window {
        readonly __JUJU_ENV__?: Readonly<{ development: boolean; globalShortcuts: boolean }>;
    }
}

// The host injects the build channel before any page script, including in optimized builds.
export const environment = window.__JUJU_ENV__ ?? { development: true, globalShortcuts: false };
export const jujuIcon = environment.development ? developmentIcon : standardIcon;

export function windowTitle(title: string) {
    return environment.development && !title.endsWith(" [DEV]") ? `${title} [DEV]` : title;
}
