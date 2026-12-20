import type { MetadataReader } from "../../sdk/database/metadata";
import type { ColumnDefinition, ForeignKeyDefinition, IndexDefinition } from "./model";

type Rows<K extends keyof MetadataReader> = Awaited<ReturnType<MetadataReader[K]>>;

export function columnDefinitions(rows: Rows<"columns">, charset: string, collation: string): ColumnDefinition[] {
    if (!rows.length) throw new Error("未读取到字段信息。");
    return rows.map(row => {
        const character = row.charset !== null || row.collation !== null
            || /^(?:char|varchar|(?:tiny|medium|long)?text|enum|set)\b/i.test(row.type);
        return {
            ...row, charset: character ? row.charset ?? charset : null,
            collation: character ? row.collation ?? collation : null,
        };
    });
}

export function indexDefinitions(rows: Rows<"indexes">) {
    const indexes = new Map<string, IndexDefinition>();
    for (const { name, type, unique, comment, visible, position, ...part } of rows) {
        let index = indexes.get(name);
        if (!index) {
            index = { name, type, unique, comment, visible, parts: [] };
            indexes.set(name, index);
        }
        if (position !== index.parts.length + 1 || (part.column === null && part.expression === null)) {
            throw new Error(`索引「${name}」的组成列不完整。`);
        }
        index.parts.push(part);
    }
    return [...indexes.values()];
}

export function foreignKeyDefinitions(rows: Rows<"foreignKeys">) {
    const keys = new Map<string, ForeignKeyDefinition>();
    for (const { name, column, referencedColumn, ...attributes } of rows) {
        let fk = keys.get(name);
        if (!fk) {
            fk = { name, columns: [], referencedColumns: [], ...attributes };
            keys.set(name, fk);
        }
        fk.columns.push(column);
        fk.referencedColumns.push(referencedColumn);
    }
    return [...keys.values()];
}
