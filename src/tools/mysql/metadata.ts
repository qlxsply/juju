import type { ColumnDefinition, ForeignKeyDefinition, IndexDefinition } from "./model";

export function text(value: unknown) {
    if (typeof value !== "string") throw new Error("MySQL 返回的元数据不完整。");
    return value;
}

export function columnDefinitions(rows: unknown[][], charset: string, collation: string): ColumnDefinition[] {
    if (!rows.length) throw new Error("未读取到字段信息。");
    return rows.map(row => {
        const type = text(row[2]);
        // MySQL reports NULL for types without character semantics, e.g. INT and BLOB.
        const character = row[7] != null || row[8] != null || /^(?:char|varchar|(?:tiny|medium|long)?text|enum|set)\b/i.test(type);
        return {
            name: text(row[1]), type, nullable: row[3] === "YES",
            defaultValue: row[4] === null ? null : String(row[4]), extra: text(row[5]), comment: text(row[6]),
            charset: character ? text(row[7] ?? charset) : null,
            collation: character ? text(row[8] ?? collation) : null,
            generationExpression: text(row[9] ?? ""),
        };
    });
}

export function indexDefinitions(rows: unknown[][]) {
    const indexes = new Map<string, IndexDefinition>();
    for (const [, , key, type, nonUnique, comment, visible, position, column, expression, prefix, direction] of rows) {
        const name = text(key);
        let index = indexes.get(name);
        if (!index) {
            index = { name, type: text(type), unique: Number(nonUnique) === 0, comment: text(comment), visible: visible === "YES", parts: [] };
            indexes.set(name, index);
        }
        if (Number(position) !== index.parts.length + 1 || (column == null && expression == null)) {
            throw new Error(`索引「${name}」的组成列不完整。`);
        }
        index.parts.push({
            column: column == null ? null : text(column), expression: expression == null ? null : text(expression),
            prefix: prefix == null ? null : Number(prefix),
            order: direction === "A" ? "ASC" : direction === "D" ? "DESC" : null,
        });
    }
    return [...indexes.values()];
}

export function foreignKeyDefinitions(rows: unknown[][]) {
    const keys = new Map<string, ForeignKeyDefinition>();
    for (const [, , key, column, schema, table, target, update, remove] of rows) {
        const name = text(key);
        let fk = keys.get(name);
        if (!fk) {
            fk = { name, columns: [], referencedSchema: text(schema), referencedTable: text(table),
                referencedColumns: [], onUpdate: text(update), onDelete: text(remove) };
            keys.set(name, fk);
        }
        fk.columns.push(text(column));
        fk.referencedColumns.push(text(target));
    }
    return [...keys.values()];
}
