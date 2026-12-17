import { invoke } from "../../services/invoke";
import { traceFor } from "../../sdk/diagnostics";
import type { Selection } from "./capture";
import { objectKey, type Identity, type ObjectDefinition, type Snapshot } from "./model";
import manifest from "./manifest.json";

const tool = manifest.id;
const folderMarker = "folder.json";
const backupMarker = "backup.json";
type Document = { name: string; text: string };
type ReadDocument = { text: string | null; revision: string | null };
type DirectoryOperation =
    | { kind: "location" }
    | { kind: "reveal"; path: string[]; file?: string }
    | { kind: "list"; path: string[] }
    | { kind: "read"; path: string[]; names: string[] }
    | { kind: "publish"; path: string[]; files: Document[]; marker: string; revision: string | null }
    | { kind: "edit"; path: string[]; name: string; file: Document; revision: string }
    | { kind: "remove"; path: string[]; marker: string; revision: string; empty: boolean };

function directory<T>(operation: DirectoryOperation, signal?: AbortSignal) {
    return invoke<T>("tool_directory_operation", { tool, operation }, undefined, signal && traceFor(signal));
}

export const revealBackup = (path: string[], file?: string) => directory<void>({ kind: "reveal", path, file });

export interface Folder {
    name: string;
    note: string;
    path: string[];
    revision: string;
}
interface SavedObject extends Identity { file: string }
interface BackupMetadata extends Omit<Snapshot, "objects"> {
    name: string;
    note: string;
    objects: SavedObject[];
}
export interface BackupDatabase extends BackupMetadata, Folder {}
export interface BackupVersion extends Folder { databases: BackupDatabase[] }
export interface BackupEnvironment extends Folder { versions: BackupVersion[] }
export interface BackupCatalog { root: string; environments: BackupEnvironment[] }

const readFiles = (path: string[], names: string[], signal?: AbortSignal) => directory<ReadDocument[]>({ kind: "read", path, names }, signal);
const list = (path: string[]) => directory<string[]>({ kind: "list", path });
const jsonFile = (name: string, value: unknown) => ({ name, text: JSON.stringify(value, null, 2) + "\n" });

function jsonObject(file: ReadDocument, label: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(file.text ?? "null");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* Identify the corrupt document by path below. */ }
    throw new Error(`文档无效：${label}`);
}

async function scan<T>(parent: string[], marker: string,
    load: (path: string[], file: ReadDocument & { revision: string }) => Promise<T>,
) {
    const results: T[] = [];
    const names = await list(parent);
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
        const path = [...parent, name];
        const [file] = await readFiles(path, [marker]);
        if (file.revision !== null) results.push(await load(path, { ...file, revision: file.revision }));
    }
    return results;
}

function folder(path: string[], file: ReadDocument & { revision: string }): Folder {
    const value = jsonObject(file, path.join("/"));
    if (typeof value.note !== "string") throw new Error(`目录元数据无效：${path.join("/")}`);
    return { name: path.at(-1)!, path, note: value.note, revision: file.revision };
}

export async function loadCatalog(): Promise<BackupCatalog> {
    const root = await directory<string>({ kind: "location" });
    const environments = await scan([], folderMarker, async (path, file) => ({
        ...folder(path, file),
        versions: await scan(path, folderMarker, async (path, file) => ({
            ...folder(path, file),
            databases: await scan(path, backupMarker, async (path, file): Promise<BackupDatabase> => {
                const data = jsonObject(file, path.join("/"));
                if (typeof data.schema !== "string" || typeof data.databaseDdl !== "string" || typeof data.charset !== "string"
                    || typeof data.collation !== "string" || !/^\w+$/.test(data.charset) || !/^\w+$/.test(data.collation)
                    || typeof data.completedAt !== "string" || typeof data.source !== "string" || typeof data.complete !== "boolean"
                    || typeof (data.server as Snapshot["server"] | undefined)?.version !== "string"
                    || !Array.isArray(data.objects) || !data.objects.length || data.objects.some(item =>
                        !item || typeof item.name !== "string" || !["table", "view"].includes(item.kind)
                        || typeof item.file !== "string" || !/^(table|view)-[0-9a-f-]{36}\.json$/.test(item.file))
                    || new Set(data.objects.map(objectKey)).size !== data.objects.length
                    || new Set(data.objects.map(item => item.file)).size !== data.objects.length) {
                    throw new Error(`库备份元数据无效：${path.join("/")}`);
                }
                return { ...data as unknown as BackupMetadata, ...folder(path, file) };
            }),
        })),
    }));
    return { root, environments };
}

export function checkedName(name: string, siblings: Folder[], current?: Folder) {
    if (!name || name !== name.trim() || name.length > 100) throw new Error("请输入 1～100 个字符的目录名称，首尾不能留空格。");
    const device = name.split(".", 1)[0].trimEnd();
    if (name.endsWith(".") || /^\.juju-/i.test(name) || /[\p{Cc}<>:"\\/|?*]/u.test(name)
        || /^(?:CON|NUL|PRN|AUX|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/i.test(device)) {
        throw new Error("该名称不能用作备份目录，请避开保留名称、特殊字符和结尾的句点。");
    }
    if (siblings.some(item => item !== current && item.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`同级目录中已存在「${name}」。`);
    }
    return name;
}

export function createFolder(path: string[], note: string) {
    const file = jsonFile(folderMarker, { name: path.at(-1), note });
    return directory<void>({ kind: "publish", path, files: [file], marker: file.name, revision: null });
}

export function editFolder(item: Folder | BackupDatabase, name: string, note: string) {
    const { path, revision, ...metadata } = item;
    const file = "objects" in item
        ? jsonFile(backupMarker, { ...metadata, name, note })
        : jsonFile(folderMarker, { name, note });
    return directory<void>({ kind: "edit", path, name, file, revision });
}

export function deleteFolder(item: Folder | BackupDatabase) {
    const database = "objects" in item;
    return directory<void>({ kind: "remove", path: item.path, marker: database ? backupMarker : folderMarker,
        revision: item.revision, empty: !database });
}

export function saveBackup(path: string[], snapshot: Snapshot, note: string, revision: string | null, signal?: AbortSignal) {
    const { objects, ...scope } = snapshot;
    if (!objects.length) throw new Error("至少选择一个表或视图。");
    const metadata: BackupMetadata = {
        ...scope, name: path.at(-1)!, note,
        objects: objects.map(({ name, kind, comment }) => ({ name, kind, comment: kind === "table" ? comment ?? "" : "",
            file: `${kind}-${crypto.randomUUID()}.json` })),
    };
    const files = [jsonFile(backupMarker, metadata),
        ...objects.map((object, at) => jsonFile(metadata.objects[at].file, object))];
    return directory<void>({ kind: "publish", path, files, marker: backupMarker, revision }, signal);
}

// Older backup indexes only contain names. Read missing comments lazily, scoped
// to this catalog revision, without rewriting the archived documents.
const inventories = new WeakMap<BackupDatabase, Identity[]>();
export async function backupInventory(database: BackupDatabase, signal: AbortSignal) {
    const cached = inventories.get(database);
    if (cached) return cached;
    const objects = database.objects.map(item => ({ ...item, comment: item.kind === "table" && typeof item.comment === "string" ? item.comment : "" }));
    const missing = objects.filter((item, i) => item.kind === "table" && database.objects[i].comment === undefined);
    for (let start = 0; start < missing.length; start += 64) {
        signal.throwIfAborted();
        const batch = missing.slice(start, start + 64);
        const [meta, ...files] = await readFiles(database.path, [backupMarker, ...batch.map(item => item.file)], signal);
        signal.throwIfAborted();
        if (meta.revision !== database.revision) throw new Error("备份已变化，请刷新目录后重新选择。");
        batch.forEach((item, i) => {
            const data = jsonObject(files[i], `${database.path.join("/")}/${item.name}`);
            if (data.name !== item.name || data.kind !== item.kind) throw new Error(`无法读取备份对象「${item.name}」。`);
            if (typeof data.comment === "string") item.comment = data.comment;
        });
    }
    inventories.set(database, objects);
    return objects;
}

export async function backupSnapshot(database: BackupDatabase, selection: Selection, signal: AbortSignal): Promise<Snapshot> {
    signal.throwIfAborted();
    const selected = selection === "all" ? database.objects : database.objects.filter(item => selection.includes(objectKey(item)));
    if (selection !== "all" && selected.length !== selection.length) throw new Error("所选备份对象已变化，请重新选择。");
    const [meta, ...files] = await readFiles(database.path, [backupMarker, ...selected.map(item => item.file)], signal);
    signal.throwIfAborted();
    if (meta.revision !== database.revision) throw new Error("备份已变化，请刷新目录后重新选择。");
    const objects = files.map((file, at): ObjectDefinition => {
        const item = selected[at];
        const data = jsonObject(file, `${database.path.join("/")}/${item.name}`);
        if (data.name !== item.name || data.kind !== item.kind || typeof data.ddl !== "string" || !data.ddl.trim()
            || typeof (data.server as Snapshot["server"] | undefined)?.sqlMode !== "string"
            || typeof data.capturedAt !== "string" || !Array.isArray(data.columns) || !data.columns.length
            || typeof data.charset !== "string" || typeof data.collation !== "string"
            || (item.kind === "table" && (!Array.isArray(data.indexes) || !Array.isArray(data.foreignKeys)
                || !Array.isArray(data.checks) || typeof data.engine !== "string" || typeof data.rowFormat !== "string"))) {
            throw new Error(`无法读取备份对象「${item.name}」。`);
        }
        return data as unknown as ObjectDefinition;
    });
    return { schema: database.schema, databaseDdl: database.databaseDdl, charset: database.charset, collation: database.collation,
        server: database.server, source: database.source,
        startedAt: database.startedAt, completedAt: database.completedAt, complete: database.complete, objects };
}
