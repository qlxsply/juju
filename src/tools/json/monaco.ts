import EditorWorker from "../../../node_modules/monaco-editor/esm/vs/editor/editor.worker.js?worker";
import JsonWorker from "../../../node_modules/monaco-editor/esm/vs/language/json/json.worker.js?worker";
// Monaco 0.57 loads these contributions lazily with the JSON worker. Register
// their services before the first editor creates the shared service collection.
import "monaco-editor/internal/common/workers.js";

declare global {
    interface Window {
        MonacoEnvironment?: {
            getWorker: (workerId: string, label: string) => Worker;
        };
    }
}

self.MonacoEnvironment = {
    getWorker(_workerId: string, label: string) {
        if (label === "json") return new JsonWorker();
        return new EditorWorker();
    },
};
