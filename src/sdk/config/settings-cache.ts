import { useSyncExternalStore } from "react";

export interface SettingsSnapshot<T> {
    value: T | null;
    error: string | null;
    loading: boolean;
}

export function createSettingsCache<T>(load: () => Promise<T>) {
    let snapshot: SettingsSnapshot<T> = { value: null, error: null, loading: false };
    let revision = 0;
    let pending: Promise<void> | null = null;
    const listeners = new Set<() => void>();
    const publish = (next: SettingsSnapshot<T>) => {
        snapshot = next;
        listeners.forEach(listener => listener());
    };
    const refresh = () => {
        if (pending) return pending;
        const started = revision;
        publish({ ...snapshot, loading: true });
        const request = Promise.resolve().then(load).then(value => {
            if (started === revision) publish({ value, error: null, loading: false });
        }, error => {
            if (started === revision) publish({ ...snapshot, error: String(error), loading: false });
        }).finally(() => {
            if (pending === request) pending = null;
        });
        pending = request;
        return request;
    };
    const set = (value: T) => {
        revision++;
        publish({ value, error: null, loading: false });
    };
    const useSnapshot = () => useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => snapshot,
    );
    return { refresh, set, useSnapshot, getSnapshot: () => snapshot };
}
