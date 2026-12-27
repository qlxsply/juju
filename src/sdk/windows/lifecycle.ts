import { useSyncExternalStore } from "react";

type WindowPhase = "prewarmed" | "active" | "hidden";

let phase: WindowPhase = new URLSearchParams(location.search).get("prewarm") === "1" ? "prewarmed" : "active";
const listeners = new Set<() => void>();

export function setWindowPhase(next: WindowPhase) {
    if (phase === next) return;
    if (phase === "prewarmed" && next === "active") {
        const url = new URL(location.href);
        url.searchParams.delete("prewarm");
        history.replaceState(history.state, "", url);
    }
    phase = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function useWindowPhase() {
    return useSyncExternalStore(subscribe, () => phase);
}
