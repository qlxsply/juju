import { invoke } from "../services/invoke";
import { traceFor, type Trace } from "./diagnostics";
import { decodeServiceError } from "./errors";
import type { MysqlConnectionConfig } from "./ui";
import type { SqlResult } from "./background";

export type MysqlObjectKind = "table" | "view";
export interface MysqlCertificates {
    hasCaCert: boolean;
    useClientCert: boolean;
    ca?: string;
    cert?: string;
    key?: string;
}
export interface MysqlProfile {
    config: MysqlConnectionConfig & Pick<MysqlCertificates, "hasCaCert" | "useClientCert">;
    name: string;
    revision: string;
    password: string;
}

export type MysqlMetadataRequest =
    | { kind: "version" }
    | { kind: "server" }
    | { kind: "tlsVersion" }
    | { kind: "schemas"; after?: string }
    | { kind: "objects"; schema: string; after?: string }
    | { kind: "database"; schema: string }
    | { kind: "databaseDefaults"; schema: string }
    | { kind: "object"; schema: string; name: string; object: MysqlObjectKind }
    | { kind: "objectProperties"; schema: string; name: string }
    | { kind: "columns" | "indexes" | "foreignKeys" | "checks"; schema: string; name: string; after?: string };

// Responses and parameters may include credentials or database definitions.
function call<T>(command: string, args: Record<string, unknown> = {}, trace?: Trace) {
    const instance = new URLSearchParams(window.location.search).get("instance");
    return invoke<T>(command, { ...args, instance }, undefined, trace).catch((error: unknown) => { throw decodeServiceError(error); });
}

export function commitMysqlConnections(text: string, revision: string | null, id: string,
    mode: MysqlConnectionConfig["transport"], certificates: MysqlCertificates, signal: AbortSignal) {
    return call<string>("commit_mysql_connections", { text, revision, id, mode, certificates }, traceFor(signal));
}

export type MysqlReaderOptions = Pick<MysqlProfile, "config" | "password"> & { certificates?: MysqlCertificates };

export async function openMysqlReader(
    { config, password, certificates }: MysqlReaderOptions, signal: AbortSignal,
) {
    signal.throwIfAborted();
    const { hasCaCert, useClientCert } = config;
    const trace = traceFor(signal);
    const reader = await call<string>("open_mysql_reader", { config, password, certificates: certificates ?? { hasCaCert, useClientCert } }, trace);
    const cancel = () => { void close().catch(() => undefined); };
    let closing: Promise<void> | undefined;
    const close = () => {
        signal.removeEventListener("abort", cancel);
        closing ??= call<void>("close_mysql_reader", { reader }, trace);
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
            const result = await call<SqlResult & { next?: string }>("read_mysql_metadata", { reader, request }, trace);
            signal.throwIfAborted();
            return result;
        },
    };
}
