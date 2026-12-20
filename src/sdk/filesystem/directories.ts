import { invoke } from "../../services/tauri/invoke";
import { traceFor } from "../diagnostics";
import { decodeServiceError } from "../errors";
type Document = { name: string; text: string };
export type ReadDocument = { text: string | null; revision: string | null };
type DirectoryOperation =
    | { kind: "location" }
    | { kind: "reveal"; path: string[]; file?: string }
    | { kind: "list"; path: string[] }
    | { kind: "read"; path: string[]; names: string[] }
    | { kind: "publish"; path: string[]; files: Document[]; marker: string; revision: string | null }
    | { kind: "edit"; path: string[]; name: string; file: Document; revision: string }
    | { kind: "remove"; path: string[]; marker: string; revision: string; empty: boolean };

interface DirectoryResults {
    location: string;
    reveal: void;
    list: string[];
    read: ReadDocument[];
    publish: void;
    edit: void;
    remove: void;
}

export function toolDirectory(tool: string) {
    return async <Op extends DirectoryOperation>(operation: Op, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        try {
            return await invoke<DirectoryResults[Op["kind"]]>(
                "tool_directory_operation", { tool, operation }, undefined, signal && traceFor(signal),
            );
        } catch (error) {
            throw decodeServiceError(error);
        }
    };
}
