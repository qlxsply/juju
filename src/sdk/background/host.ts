import type { MysqlConnectionOptions, SqlParameter, SqlResult, SqlExecution } from "../database/mysql";
import type { ConfigFile, ConfigSnapshot } from "../config/types";
import { decodeServiceError, ToolServiceError } from "../errors";

export interface DocumentSnapshot {
    text: string | null;
    revision: string | null;
}

export type BackgroundEvent =
    | { type: "start" | "stop" }
    | { type: "clock"; reason: "periodic" | "resumeOrClockChange" }
    | { type: "files" }
    | { type: "fileChanged"; id: string; rescan: boolean }
    | { type: "connectionChanged"; connectionId: string; previous: ConnectionState; state: ConnectionState }
    | { type: "task"; id: string; data: unknown }
    | { type: "window"; id: string; error?: string }
    | { type: "request"; method: string; data: unknown };

type NativeReply = { value: unknown } | { error: unknown };
export type ConnectionState = "unknown" | "connected" | "disconnected";
declare function jujuHost(request: string): string;
const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

function call<T>(op: string, fields: object = {}): T {
    const result = JSON.parse(jujuHost(JSON.stringify({ op, ...fields }))) as NativeReply;
    if ("error" in result) throw decodeServiceError(result.error);
    return result.value as T;
}

function io<T>(op: string, fields: object): Promise<T> {
    return new Promise((resolve, reject) => {
        const id = call<string>(op, fields);
        pending.set(id, { resolve: value => resolve(value as T), reject });
    });
}

export const host = {
    listFiles: () => io<{ name: string; modifiedAtUtc: string | null }[]>("listFiles", {}),
    readRuntime: (name: string) => io<DocumentSnapshot>("readRuntime", { name }),
    writeRuntime: (name: string, text: string, revision: string | null) => io<string>("writeRuntime", { name, text, revision }),
    read: (name: string) => io<DocumentSnapshot>("read", { name }),
    write: (name: string, text: string, revision: string | null) => io<string>("write", { name, text, revision }),
    readConfig: (file: ConfigFile) => io<ConfigSnapshot>("readConfig", { file }),
    updateConfig: (file: ConfigFile, revision: string, changes: Record<string, unknown>) =>
        io<void>("updateConfig", { file, revision, changes }),
    watch: () => io<void>("watch", {}),
    watchFile: (id: string, path: string) => io<void>("watchExternal", { id, path }),
    unwatchFile: (id: string) => io<void>("unwatchExternal", { id }),
    readWatchedFile: (id: string) => io<string | null>("readExternal", { id }),
    openConnection: ({ config, password, certificates = { hasCaCert: false, useClientCert: false } }: MysqlConnectionOptions) =>
        io<string>("openConnection", { config, password, certificates }),
    watchConnection: (connectionId: string) => io<ConnectionState>("watchConnection", { connectionId }),
    releaseConnection: (connectionId: string) => io<void>("releaseConnection", { connectionId }),
    query: (connectionId: string, sql: string, parameters: SqlParameter[] = []) =>
        io<SqlResult>("query", { connectionId, sql, parameters }),
    execute: (connectionId: string, sql: string, parameters: SqlParameter[] = []) =>
        io<SqlExecution>("execute", { connectionId, sql, parameters }),
    now: () => call<{ local: string; timestamp: number }>("now"),
    localTimestamp: (local: string) => call<number | null>("localTimestamp", { local }),
    isWorkday: (date: string) => io<boolean>("isWorkday", { date }),
    uuid: () => call<string>("uuid"),
    schedule: (id: string, at: number, data?: unknown) => call<void>("schedule", { id, at, data }),
    schedulePeriodic: (id: string, at: number, intervalMs: number, data?: unknown) =>
        call<void>("schedule", { id, at, intervalMs, data }),
    cancel: (id: string) => call<void>("cancel", { id }),
    openWindow: (id: string, window: string, key?: string, title?: string, data?: unknown) =>
        call<void>("openWindow", { id, window, key, title, data }),
    closeWindow: (id: string, window: string, key: string) => call<void>("closeWindow", { id, window, key }),
    notify: (title: string, body: string) => io<void>("notify", { title, body }),
    emit: (event: string, data: unknown = null) => call<void>("emit", { event, data }),
    warn: (message: string) => call<void>("warn", { message }),
    diagnostic(event: string, count?: number, durationMs?: number) {
        try { call<void>("diagnostic", { event, count, durationMs }); }
        catch { /* Diagnostics must never interrupt persistence. */ }
    },
};

export function defineBackground(dispatch: (event: BackgroundEvent) => unknown) {
    const success = (value: unknown) => JSON.stringify({ value: value ?? null });
    const failure = (error: unknown) => JSON.stringify({
        error: error instanceof ToolServiceError ? error.details : decodeServiceError(error).message,
    });
    Object.assign(globalThis, {
        jujuDispatch(message: string) {
            try {
                const value = dispatch(JSON.parse(message) as BackgroundEvent) ?? null;
                if (typeof value === "object" && value !== null && "then" in value && typeof value.then === "function") {
                    return Promise.resolve(value).then(success, failure);
                }
                return success(value);
            } catch (error) {
                return failure(error);
            }
        },
        jujuCompleteIo(id: string, message: string) {
            const handler = pending.get(id);
            if (!handler) return;
            pending.delete(id);
            const result = JSON.parse(message) as NativeReply;
            if ("error" in result) handler.reject(decodeServiceError(result.error));
            else handler.resolve(result.value);
        },
        jujuForgetIo() { pending.clear(); },
    });
}
