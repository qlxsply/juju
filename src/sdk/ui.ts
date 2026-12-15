import { invoke } from "../services/invoke";
import { invoke as invokePrivate } from "@tauri-apps/api/core";
import type { DocumentSnapshot } from "./background";
import type { ConfigFile, ConfigSnapshot } from "./config";
import { decodeServiceError } from "./errors";

function unwrap<T>(result: Promise<T>): Promise<T> {
    return result.catch((error: unknown) => { throw decodeServiceError(error); });
}

export interface ToolFileEntry {
    name: string;
    modifiedAtUtc: string | null;
}

export interface ImportedText {
    name: string;
    text: string;
}

export interface MysqlConnectionConfig {
    id: string;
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

export function saveMysqlConnection(config: MysqlConnectionConfig, password: string | null) {
    // The application invoke wrapper logs arguments when debug logging is enabled.
    return invokePrivate<void>("save_mysql_connection", { config, password });
}

export function toolClient(tool: string) {
    return {
        request: <T>(method: string, data: unknown = null) => unwrap(invoke<T>("run_tool_request", {
            tool, method, data, instance: new URLSearchParams(window.location.search).get("instance"),
        })),
        readDocument: (name: string) => unwrap(invokePrivate<DocumentSnapshot>("read_tool_document", { tool, name })),
        writeDocument: (name: string, text: string, revision: string | null) =>
            unwrap(invokePrivate<string>("write_tool_document", { tool, name, text, revision })),
        deleteDocument: (name: string, revision: string) =>
            unwrap(invokePrivate<void>("delete_tool_document", { tool, name, revision })),
        exportText: (name: string, extension: string, text: string) =>
            unwrap(invokePrivate<boolean>("export_tool_text", { tool, name, extension, text })),
        readConfig: (file: ConfigFile) => unwrap(invokePrivate<ConfigSnapshot>("read_tool_config", { tool, file })),
        updateConfig: (file: ConfigFile, revision: string, changes: Record<string, unknown>) =>
            unwrap(invokePrivate<void>("update_tool_config", { tool, file, revision, changes })),
        listFiles: (folder: string) => invoke<ToolFileEntry[]>("list_tool_files", { tool, folder }),
        moveFile: (from: string, to: string) => invoke<void>("move_tool_file", { tool, from, to }),
        chooseImports: (extension: string, title: string) =>
            invoke<ImportedText[]>("choose_tool_import_files", { tool, extension, title }),
        readFileDrop: (extension: string) => invoke<ImportedText[]>("read_tool_file_drop", { tool, extension }),
        copyFile: (name: string) => invoke<void>("copy_tool_file", { tool, name }),
        chooseExternalFile: () => invoke<string | null>("choose_external_file", { tool }),
        open: (window: string, key: string | null = null, data: unknown = null) =>
            invokePrivate<void>("open_builtin_window", { tool, window, key, data }),
        readWindowData: <T>(instance: string) => invokePrivate<T | null>("read_builtin_window_data", { instance }),
    };
}

/** A settings interaction edits one category and uses the revision it read. */
export async function saveToolConfig(
    client: ReturnType<typeof toolClient>,
    config: ConfigSnapshot,
    shortcuts: ConfigSnapshot,
    ordinaryValues: Record<string, unknown>,
    shortcutValues: Record<string, unknown>,
) {
    const delta = (snapshot: ConfigSnapshot, values: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(values).filter(([id, value]) => snapshot.values[id] !== value));
    const ordinary = delta(config, ordinaryValues);
    const keys = delta(shortcuts, shortcutValues);
    if (Object.keys(ordinary).length && Object.keys(keys).length) throw new Error("请分别保存普通设置与快捷键。");
    if (Object.keys(ordinary).length) await client.updateConfig("settings", config.revision, ordinary);
    if (Object.keys(keys).length) await client.updateConfig("shortcuts", shortcuts.revision, keys);
}
