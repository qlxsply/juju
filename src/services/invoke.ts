import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { begin, record, windowReady, type Trace } from "../sdk/diagnostics";

const quiet = /^(load_|get_|read_|list_|remember_|check_|complete_|log_|is_|diagnostics|heartbeat)/;
const propagated = new Set(["run_tool_request", "open_registered_tool_window", "open_builtin_window",
    "open_settings_window_command", "close_window_command", "read_tool_document", "write_tool_document",
    "read_mysql_metadata", "save_app_settings", "load_app_settings", "load_settings_page_settings",
    "tool_directory_operation", "read_tool_config", "update_tool_config", "commit_mysql_connections", "show_main_window"]);

export async function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions, parent?: Trace): Promise<T> {
    const fields = args as Record<string, unknown> | undefined;
    const tool = command === "open_registered_tool_window" ? fields?.id : fields?.tool;
    const kind = (fields?.request as { kind?: string } | undefined)?.kind;
    const name = command === "run_tool_request" ? `${tool}.${fields?.method}` :
        command === "read_mysql_metadata" ? `mysql.metadata.${kind}` : command;
    const trace = begin(name, parent, undefined, typeof tool === "string" ? tool : undefined);
    const start = performance.now();
    const threshold = command.includes("mysql") ? 2000 : command.includes("settings") && command.startsWith("load") ? 100
        : command === "read_tool_document" ? 200 : command === "write_tool_document" ? 300 : 1000;
    const detail = quiet.test(command) || /^(toto\.(items|history|preview)|close_mysql_reader|tool_directory_operation)$/.test(name)
        || (parent !== undefined && command === "write_tool_document");
    try {
        const result = await tauriInvoke<T>(command, propagated.has(command) ? { ...fields, diagnostic: trace } : args, options);
        record(trace, name, start, threshold, detail, undefined, Array.isArray(result) ? result.length : undefined);
        return result;
    } catch (error) {
        record(trace, name, start, threshold, detail, error ?? "failed");
        throw error;
    } finally {
        if (command === "complete_window_ready") windowReady();
    }
}
