import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// Diagnostic transport must not record itself.
export const sendEvents = (events: unknown[]) => invoke<void>("log_frontend_events", { events });
export const subscribePolicy = <T>(update: (policy: T) => void) =>
    listen<T>("app:log-policy", event => update(event.payload));
