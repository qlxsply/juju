import { ToolServiceError } from "../../sdk/errors";

export function browserDocuments(tool: string) {
    const storagePrefix = `juju-${tool}-file:`;
    return {
        async readDocument(name: string) {
            const text = localStorage.getItem(storagePrefix + name);
            return { text, revision: text };
        },
        async writeDocument(name: string, text: string, expected: string | null) {
            const key = storagePrefix + name;
            if (localStorage.getItem(key) !== expected) {
                throw new ToolServiceError({ code: "conflict", message: "工具文档已变更，请重新读取后再保存。", retryable: false });
            }
            localStorage.setItem(key, text);
            return text;
        },
        async listFiles(folder: string) {
            const prefix = `${storagePrefix}${folder}/`;
            return Object.keys(localStorage).filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
                .map(key => ({ name: key.slice(prefix.length), modifiedAtUtc: null }));
        },
        async moveFile(from: string, to: string) {
            const text = localStorage.getItem(storagePrefix + from);
            if (text === null) throw new Error("文档不存在。");
            await this.writeDocument(to, text, null);
            localStorage.removeItem(storagePrefix + from);
        },
    };
}
