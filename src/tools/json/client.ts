import { isDesktop } from "../../sdk/windows/host";
import { saveToolConfig, toolClient } from "../../sdk/ui";
import { JsonDocuments } from "./documents";
import manifest from "./manifest.json";
import { normalizeJsonSettings, type JsonSettings } from "./preferences";

const native = toolClient(manifest.id);
export const documents = new JsonDocuments(native);
export const chooseJsonImportFiles = () => native.chooseImports("json", "导入 JSON 文档");
export const readJsonFileDrop = () => native.readFileDrop("json");
export const copyJsonDocumentFile = (name: string) => native.copyFile(`documents/${name}`);

const settingsFile = "browser-settings-v1";
export const settingsChangedEvent = `${manifest.id}:settings-file-changed`;

async function readNativeSettings() {
    const [config, shortcuts] = await Promise.all([native.readConfig("settings"), native.readConfig("shortcuts")]);
    return { config, shortcuts, settings: normalizeJsonSettings({ ...config.values, shortcuts: shortcuts.values }, true) };
}
export async function loadJsonSettings() {
    if (isDesktop()) return (await readNativeSettings()).settings;
    return normalizeJsonSettings(JSON.parse((await native.readDocument(settingsFile)).text ?? "{}"));
}

let settingsQueue: Promise<unknown> = Promise.resolve();
export function changeJsonSettings(update: (value: JsonSettings) => JsonSettings) {
    const commit = settingsQueue.then(async () => {
        if (isDesktop()) {
            const previous = await readNativeSettings();
            const next = normalizeJsonSettings(update(previous.settings), true);
            const { shortcuts, ...ordinary } = next;
            await saveToolConfig(native, previous.config, previous.shortcuts, ordinary, shortcuts);
            return next;
        }
        const previous = await native.readDocument(settingsFile);
        const next = normalizeJsonSettings(update(normalizeJsonSettings(JSON.parse(previous.text ?? "{}"))));
        await native.writeDocument(settingsFile, JSON.stringify(next), previous.revision);
        return next;
    });
    settingsQueue = commit.catch(() => undefined);
    return commit;
}
