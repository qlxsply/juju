import { invoke } from "@tauri-apps/api/core";
import { decodeServiceError } from "./errors";
import type { MysqlConnectionConfig } from "./ui";
import type { SqlResult } from "./background";

export type MysqlObjectKind = "table" | "view";
export interface MysqlProfile {
    config: MysqlConnectionConfig;
    name: string;
    revision: string;
    password: string;
}

export type MysqlMetadataRequest =
    | { kind: "server" }
    | { kind: "schemas"; after?: string }
    | { kind: "objects"; schema: string; after?: string }
    | { kind: "database"; schema: string }
    | { kind: "databaseDefaults"; schema: string }
    | { kind: "object"; schema: string; name: string; object: MysqlObjectKind }
    | { kind: "columns"; schema: string; name: string; after?: string };

// Responses and parameters may include credentials or database definitions.
function call<T>(command: string, args: Record<string, unknown> = {}) {
    const instance = new URLSearchParams(window.location.search).get("instance");
    return invoke<T>(command, { ...args, instance }).catch((error: unknown) => { throw decodeServiceError(error); });
}

export async function openMysqlReader(
    { config, password }: Pick<MysqlProfile, "config" | "password">, signal: AbortSignal,
) {
    signal.throwIfAborted();
    const reader = await call<string>("open_mysql_reader", { config, password });
    const cancel = () => { void close().catch(() => undefined); };
    let closing: Promise<void> | undefined;
    const close = () => {
        signal.removeEventListener("abort", cancel);
        closing ??= call<void>("close_mysql_reader", { reader });
        return closing;
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) {
        await close();
        signal.throwIfAborted();
    }
    return {
        close,
        async read(request: MysqlMetadataRequest) {
            signal.throwIfAborted();
            const result = await call<SqlResult & { next?: string }>("read_mysql_metadata", { reader, request });
            signal.throwIfAborted();
            return result;
        },
    };
}
