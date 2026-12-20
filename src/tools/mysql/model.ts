import type { MysqlObjectKind } from "../../sdk/database/mysql";

export interface Server {
    version: string;
    id?: string;
    caseMode: number;
    sqlMode: string;
}

export interface Identity {
    name: string;
    kind: MysqlObjectKind;
    comment?: string;
}

export interface ColumnDefinition {
    name: string;
    type: string;
    nullable: boolean;
    defaultValue: string | null;
    extra: string;
    comment: string;
    charset?: string | null;
    collation?: string | null;
    generationExpression?: string;
}

export interface IndexDefinition {
    name: string;
    type: string;
    unique: boolean;
    visible: boolean;
    comment: string;
    parts: {
        column: string | null;
        expression: string | null;
        prefix: number | null;
        order: "ASC" | "DESC" | null;
    }[];
}

export interface ForeignKeyDefinition {
    name: string;
    columns: string[];
    referencedSchema: string;
    referencedTable: string;
    referencedColumns: string[];
    onUpdate: string;
    onDelete: string;
}

export interface ObjectDefinition extends Identity {
    ddl: string;
    columns?: ColumnDefinition[];
    charset?: string;
    collation?: string;
    engine?: string;
    rowFormat?: string;
    indexes?: IndexDefinition[];
    foreignKeys?: ForeignKeyDefinition[];
    checks?: { name: string; clause: string; enforced: boolean }[];
    capturedAt: string;
    server: Server;
}

export interface Snapshot {
    schema: string;
    databaseDdl: string;
    charset: string;
    collation: string;
    server: Server;
    source: string;
    sourceId?: string;
    startedAt: string;
    completedAt: string;
    complete: boolean;
    objects: ObjectDefinition[];
}

export const labelKind = (kind: MysqlObjectKind) => kind === "table" ? "表" : "视图";
export const objectKey = ({ kind, name }: Identity) => `${kind}:${name}`;
