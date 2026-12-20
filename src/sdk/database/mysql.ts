import { invoke } from "../../services/tauri/invoke";
import { traceFor, type Trace } from "../diagnostics";
import { decodeServiceError } from "../errors";
import { metadataReader } from "./metadata";

export type SqlParameter = string | number | boolean | null;
export interface SqlResult { columns: string[]; rows: unknown[][] }
export interface SqlExecution { rowsAffected: string; lastInsertId: string }
export type MysqlObjectKind = "table" | "view";
export interface MysqlCertificates {
    hasCaCert: boolean;
    useClientCert: boolean;
    ca?: string;
    cert?: string;
    key?: string;
}
export interface MysqlConnectionConfig {
    host: string;
    port: number;
    user: string;
    database?: string;
    transport: "verifyIdentity" | "verifyCa" | "required" | "preferred" | "disabled";
    intervalMs: number;
    connectTimeoutSec: number;
    readTimeoutSec: number;
    consecutiveFailures: number;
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

export function validateMysqlTls(mode: MysqlConnectionConfig["transport"], certificates: MysqlCertificates) {
    return call<void>("validate_mysql_tls", { mode, certificates });
}

export interface MysqlConnectionOptions {
    config: MysqlConnectionConfig;
    password: string;
    certificates?: MysqlCertificates;
}
export async function openMysqlSession(
    { config, password, certificates = { hasCaCert: false, useClientCert: false } }: MysqlConnectionOptions,
    signal: AbortSignal,
) {
    signal.throwIfAborted();
    const trace = traceFor(signal);
    const session = await call<string>("open_mysql_session", { config, password, certificates }, trace);
    const cancel = () => { void close().catch(() => undefined); };
    let closing: Promise<void> | undefined;
    const close = () => {
        signal.removeEventListener("abort", cancel);
        closing ??= call<void>("close_mysql_session", { session }, trace);
        return closing;
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) {
        await close();
        signal.throwIfAborted();
    }
    const statement = <T>(execute: boolean, sql: string, parameters: SqlParameter[]) => {
        signal.throwIfAborted();
        return call<T>("run_mysql_statement", { session, sql, parameters, execute }, trace);
    };
    return {
        close,
        query: (sql: string, parameters: SqlParameter[] = []) => statement<SqlResult>(false, sql, parameters),
        execute: (sql: string, parameters: SqlParameter[] = []) => statement<SqlExecution>(true, sql, parameters),
        metadata: metadataReader(async (request: MysqlMetadataRequest) => {
            signal.throwIfAborted();
            const result = await call<SqlResult & { next?: string }>("read_mysql_metadata", { session, request }, trace);
            signal.throwIfAborted();
            return result;
        }),
    };
}
