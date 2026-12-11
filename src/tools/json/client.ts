import { isTauri } from "@tauri-apps/api/core";
import { toolClient } from "../../sdk/ui";
import { JsonDocuments, type DocumentFiles } from "./documents";
import manifest from "./manifest.json";
import { normalizeJsonSettings, type JsonSettings } from "./preferences";

const native = toolClient(manifest.id);
const storagePrefix = "juju-json-file:";
const browser: DocumentFiles = {
    async readDocument(name) {
        const text = localStorage.getItem(storagePrefix + name);
        return { text, revision: text };
    },
    async writeDocument(name, text, expected) {
        const key = storagePrefix + name;
        if (localStorage.getItem(key) !== expected) throw new Error("工具文档已变更，请重新读取后再保存。");
        localStorage.setItem(key, text);
        return text;
    },
    async listFiles(folder) {
        const prefix = `${storagePrefix}${folder}/`;
        return Object.keys(localStorage).filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
            .map(key => ({ name: key.slice(prefix.length), modifiedAtUtc: null }));
    },
    async moveFile(from, to) {
        const text = localStorage.getItem(storagePrefix + from);
        if (text === null) throw new Error("文档不存在。");
        await this.writeDocument(to, text, null);
        localStorage.removeItem(storagePrefix + from);
    },
};

const files = isTauri() ? native : browser;
export const documents = new JsonDocuments(files);
export const chooseJsonImportFiles = () => native.chooseImports("json", "导入 JSON 文档");
export const readJsonFileDrop = () => native.readFileDrop("json");
export const copyJsonDocumentFile = (name: string) => native.copyFile(`documents/${name}`);
export const JSON_WINDOW_WIDTH = manifest.windows.main.width;
export const JSON_WINDOW_HEIGHT = manifest.windows.main.height;

const settingsFile = "settings.json";
export const settingsChangedEvent = `${manifest.id}:settings-file-changed`;

export async function loadJsonSettings() {
    const { text } = await files.readDocument(settingsFile);
    return normalizeJsonSettings(JSON.parse(text ?? "{}"));
}

let settingsQueue: Promise<unknown> = Promise.resolve();
export function changeJsonSettings(update: (value: JsonSettings) => JsonSettings) {
    const commit = settingsQueue.then(async () => {
        const previous = await files.readDocument(settingsFile);
        const next = normalizeJsonSettings(update(normalizeJsonSettings(JSON.parse(previous.text ?? "{}"))));
        await files.writeDocument(settingsFile, `${JSON.stringify(next, null, 2)}\n`, previous.revision);
        return next;
    });
    settingsQueue = commit.catch(() => undefined);
    return commit;
}
