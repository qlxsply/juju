import type { DocumentSnapshot } from "../../sdk/background/host";
import type { Trace } from "../../sdk/diagnostics";
import type { ImportedText, ToolFileEntry } from "../../sdk/ui";
import { ToolServiceError } from "../../sdk/errors.ts";

export interface JsonDocument {
    id: string;
    fileName: string;
    order: number;
    createdAtUtc: string;
    updatedAtUtc: string;
    source: { kind: string; originalFileName?: string };
}

export interface JsonDocumentSnapshot {
    document: JsonDocument;
    content: string;
    revision: string;
}

export interface DocumentFiles {
    readDocument(name: string, trace?: Trace): Promise<DocumentSnapshot>;
    writeDocument(name: string, text: string, revision: string | null, trace?: Trace): Promise<string>;
    listFiles(folder: string): Promise<ToolFileEntry[]>;
    moveFile(from: string, to: string): Promise<void>;
}

type Move =
    | { kind: "rename"; id: string; name: string }
    | { kind: "trash"; id: string; name: string };

interface Metadata {
    schemaVersion: 1;
    sequence: { date: string; last: number };
    documents: JsonDocument[];
    pendingMove?: Move;
}

interface MetadataSnapshot { data: Metadata; revision: string | null }

const metadataFile = "metadata.json";
const documentsFolder = "documents";
const trashFolder = ".trash";
const documentPath = (name: string) => `${documentsFolder}/${name}`;
const nowUtc = () => new Date().toISOString();
const folded = (name: string) => name.toLowerCase();

function safeName(name: unknown): name is string {
    return typeof name === "string" && name.length > 0 && name.length <= 255
        && name !== "." && !name.endsWith(".") && !name.endsWith(" ")
        && ![...name].some(character => character.charCodeAt(0) < 32 || character === "\u007f" || '<>:"/\\|?*'.includes(character))
        && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i.test(name.split(".")[0].trimEnd());
}

function jsonName(name: unknown): name is string {
    return safeName(name) && /\.json$/i.test(name);
}

function normalizeName(name: string): string {
    const trimmed = name.trim();
    const fileName = /\.json$/i.test(trimmed) ? trimmed : `${trimmed}.json`;
    if (!safeName(trimmed) || trimmed.includes("..") || !jsonName(fileName)) throw new Error("文件名包含无效字符或保留名称。");
    return fileName;
}

function truncateName(name: string, length: number): string {
    return name.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}

function validDocument(entry: JsonDocument) {
    return entry && typeof entry.id === "string" && entry.id.length > 0 && jsonName(entry.fileName)
        && Number.isSafeInteger(entry.order) && entry.order >= 0
        && typeof entry.createdAtUtc === "string" && typeof entry.updatedAtUtc === "string"
        && entry.source && typeof entry.source.kind === "string"
        && (entry.source.originalFileName === undefined || typeof entry.source.originalFileName === "string");
}

function decodeMetadata(text: string): Metadata {
    const value = JSON.parse(text) as Metadata;
    if (value?.schemaVersion !== 1 || !value.sequence || typeof value.sequence.date !== "string"
        || !Number.isSafeInteger(value.sequence.last) || value.sequence.last < 0
        || !Array.isArray(value.documents) || !value.documents.every(validDocument)
        || new Set(value.documents.map(row => row.id)).size !== value.documents.length
        || new Set(value.documents.map(row => folded(row.fileName))).size !== value.documents.length) {
        throw new Error("JSON 文档索引无效。");
    }
    const move = value.pendingMove;
    if (move !== undefined && (!move || !jsonName(move.name) || !value.documents.some(row => row.id === move.id)
        || (move.kind !== "rename" && move.kind !== "trash"))) {
        throw new Error("JSON 文档操作记录无效。");
    }
    return value;
}

function setOrder(documents: JsonDocument[]) {
    documents.forEach((document, order) => { document.order = order; });
}

function getDocument(data: Metadata, id: string): JsonDocument {
    const document = data.documents.find(row => row.id === id);
    if (!document) throw new Error("文档不存在。");
    return document;
}

export class JsonDocuments {
    private files: DocumentFiles;
    private queue: Promise<unknown> = Promise.resolve();
    private pending = 0;

    get busy() {
        return this.pending > 0;
    }

    async waitForIdle() {
        while (this.busy) await this.queue;
    }

    constructor(files: DocumentFiles) {
        this.files = files;
    }

    private serialize<T>(task: () => Promise<T>): Promise<T> {
        this.pending++;
        const result = this.queue.then(task).finally(() => { this.pending--; });
        this.queue = result.catch(() => undefined);
        return result;
    }

    private async commit(snapshot: MetadataSnapshot) {
        setOrder(snapshot.data.documents);
        snapshot.revision = await this.files.writeDocument(metadataFile, `${JSON.stringify(snapshot.data, null, 2)}\n`, snapshot.revision);
    }

    private async load(trace?: Trace): Promise<MetadataSnapshot> {
        const stored = await this.files.readDocument(metadataFile, trace);
        let data: Metadata = { schemaVersion: 1, sequence: { date: "", last: 0 }, documents: [] };
        let rebuild = stored.text === null;
        if (stored.text !== null) {
            try {
                data = decodeMetadata(stored.text);
            } catch {
                await this.files.writeDocument(`metadata.corrupt-${crypto.randomUUID()}.json`, stored.text, null);
                rebuild = true;
            }
        }
        data.documents.sort((left, right) => left.order - right.order);
        const snapshot = { data, revision: stored.revision };
        if (data.pendingMove) await this.recoverMove(snapshot);
        if (rebuild) await this.reconcile(snapshot, true);
        return snapshot;
    }

    private finishMove(data: Metadata, move: Move) {
        const document = getDocument(data, move.id);
        if (move.kind === "rename") {
            document.fileName = move.name;
            document.updatedAtUtc = nowUtc();
        } else {
            data.documents = data.documents.filter(row => row.id !== move.id);
        }
        delete data.pendingMove;
    }

    private async recoverMove(snapshot: MetadataSnapshot) {
        const move = snapshot.data.pendingMove!;
        const document = getDocument(snapshot.data, move.id);
        const entries = await this.files.listFiles(documentsFolder);
        const destination = move.kind === "rename" ? entries : await this.files.listFiles(trashFolder);
        if (!entries.some(file => file.name === document.fileName) && destination.some(file => file.name === move.name)) {
            this.finishMove(snapshot.data, move);
        } else {
            delete snapshot.data.pendingMove;
        }
        await this.commit(snapshot);
    }

    private async reconcile(snapshot: MetadataSnapshot, force = false) {
        const files = await this.files.listFiles(documentsFolder);
        const names = new Map(files.filter(file => jsonName(file.name)).map(file => [folded(file.name), file]));
        let changed = force || snapshot.revision === null;
        const docs = snapshot.data.documents;
        snapshot.data.documents = docs.filter(document => {
            const file = names.get(folded(document.fileName));
            if (!file) return false;
            if (document.fileName !== file.name) changed = true;
            document.fileName = file.name;
            names.delete(folded(file.name));
            return true;
        });
        changed ||= docs.length !== snapshot.data.documents.length || names.size > 0;
        const recovered = [...names.values()].sort((a, b) => a.name.localeCompare(b.name));
        for (const file of recovered) {
            const document = this.newDocument(file.name, "recovered");
            if (file.modifiedAtUtc) document.updatedAtUtc = file.modifiedAtUtc;
            snapshot.data.documents.push(document);
        }
        if (changed) await this.commit(snapshot);
        return files;
    }

    private newDocument(fileName: string, kind: string): JsonDocument {
        const now = nowUtc();
        return { id: crypto.randomUUID(), fileName, order: 0, createdAtUtc: now, updatedAtUtc: now, source: { kind } };
    }

    list(): Promise<JsonDocument[]> {
        return this.serialize(async () => {
            const snapshot = await this.load();
            const files = await this.reconcile(snapshot);
            const modified = new Map(files.map(file => [file.name, file.modifiedAtUtc]));
            return snapshot.data.documents.map(doc => ({ ...doc, updatedAtUtc: modified.get(doc.fileName) ?? doc.updatedAtUtc }));
        });
    }

    open(id: string): Promise<JsonDocumentSnapshot> {
        return this.serialize(async () => {
            const { data } = await this.load();
            const document = getDocument(data, id);
            const { text, revision } = await this.files.readDocument(documentPath(document.fileName));
            if (text === null || revision === null) throw new Error("文档已被外部移动或删除。");
            return { document, content: text, revision };
        });
    }

    create(): Promise<JsonDocumentSnapshot> {
        return this.serialize(async () => {
            const snapshot = await this.load();
            const files = await this.reconcile(snapshot);
            const names = new Set(files.map(file => folded(file.name)));
            const date = new Date();
            const today = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
            let sequence = snapshot.data.sequence.date === today ? snapshot.data.sequence.last : 0;
            let fileName: string;
            do {
                if (!Number.isSafeInteger(++sequence)) throw new Error("当日文档序号已超出范围。");
                fileName = `${today}-${sequence}.json`;
            } while (names.has(fileName));
            const document = this.newDocument(fileName, "created");
            const revision = await this.files.writeDocument(documentPath(fileName), "{}", null);
            snapshot.data.sequence = { date: today, last: sequence };
            snapshot.data.documents.unshift(document);
            await this.commit(snapshot);
            return { document, content: "{}", revision };
        });
    }

    save(id: string, content: string, expected?: string, trace?: Trace): Promise<string> {
        return this.serialize(async () => {
            const { data } = await this.load(trace);
            const path = documentPath(getDocument(data, id).fileName);
            const revision = expected ?? (await this.files.readDocument(path, trace)).revision;
            try {
                return await this.files.writeDocument(path, content, revision, trace);
            } catch (error) {
                if (error instanceof ToolServiceError && error.details.code === "conflict") {
                    throw new Error("文件已在外部修改；请重新加载或确认覆盖。", { cause: error });
                }
                throw error;
            }
        });
    }

    rename(id: string, name: string): Promise<JsonDocument> {
        return this.serialize(async () => {
            const snapshot = await this.load();
            const document = getDocument(snapshot.data, id);
            const fileName = normalizeName(name);
            if (fileName === document.fileName) return document;
            const files = await this.files.listFiles(documentsFolder);
            const occupied = files.some(file => file.name !== document.fileName && folded(file.name) === folded(fileName));
            if (occupied || snapshot.data.documents.some(row => row.id !== id && folded(row.fileName) === folded(fileName))) {
                throw new Error("同名文档已存在。");
            }
            await this.move(snapshot, { kind: "rename", id, name: fileName });
            return document;
        });
    }

    trash(id: string): Promise<void> {
        return this.serialize(async () => {
            const snapshot = await this.load();
            const { fileName } = getDocument(snapshot.data, id);
            const prefix = `${crypto.randomUUID()}__`;
            const name = `${prefix}${truncateName(fileName.slice(0, -5), 250 - prefix.length)}.json`;
            await this.move(snapshot, { kind: "trash", id, name });
        });
    }

    private async move(snapshot: MetadataSnapshot, move: Move) {
        const document = getDocument(snapshot.data, move.id);
        const destination = move.kind === "rename" ? documentsFolder : trashFolder;
        snapshot.data.pendingMove = move;
        // If the process is interrupted, the next load can recover from the actual file names.
        await this.commit(snapshot);
        await this.files.moveFile(documentPath(document.fileName), `${destination}/${move.name}`);
        this.finishMove(snapshot.data, move);
        await this.commit(snapshot);
    }

    reorder(id: string, order: number): Promise<JsonDocument[]> {
        return this.serialize(async () => {
            const snapshot = await this.load();
            const rows = snapshot.data.documents;
            const document = getDocument(snapshot.data, id);
            rows.splice(rows.indexOf(document), 1);
            rows.splice(Math.max(0, Math.min(order, rows.length)), 0, document);
            await this.commit(snapshot);
            return rows;
        });
    }

    import(files: ImportedText[]): Promise<JsonDocument[]> {
        return this.serialize(async () => {
            const snapshot = await this.load();
            const existing = await this.reconcile(snapshot);
            const names = new Set(existing.map(file => folded(file.name)));
            const imported: JsonDocument[] = [];
            for (const file of files) {
                const original = normalizeName(file.name);
                let name = original;
                let suffix = 2;
                while (names.has(folded(name))) {
                    const extension = `-${suffix++}.json`;
                    name = `${truncateName(original.slice(0, -5), 255 - extension.length)}${extension}`;
                }
                const document = this.newDocument(name, "imported");
                document.source.originalFileName = file.name;
                await this.files.writeDocument(documentPath(name), file.text, null);
                names.add(folded(name));
                snapshot.data.documents.unshift(document);
                await this.commit(snapshot);
                imported.push(document);
            }
            return imported;
        });
    }
}
