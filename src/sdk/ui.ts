import { invoke } from "../services/invoke";
import { invoke as invokePrivate } from "@tauri-apps/api/core";
import type { DocumentSnapshot } from "./background";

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
    transport: "verifyIdentity" | "required" | "localOnly";
    intervalMs: number;
    timeoutMs: number;
    consecutiveFailures: number;
}

export function saveMysqlConnection(config: MysqlConnectionConfig, password: string | null) {
    // The application invoke wrapper logs arguments when debug logging is enabled.
    return invokePrivate<void>("save_mysql_connection", { config, password });
}

export function toolClient(tool: string) {
    return {
        request: <T>(method: string, data: unknown = null) => invoke<T>("run_tool_request", { tool, method, data }),
        readDocument: (name: string) => invoke<DocumentSnapshot>("read_tool_document", { tool, name }),
        writeDocument: (name: string, text: string, revision: string | null) =>
            invoke<string>("write_tool_document", { tool, name, text, revision }),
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
