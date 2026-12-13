import type { MysqlObjectKind } from "../../sdk/mysql";

export interface Server {
    version: string;
    id?: string;
    caseMode: number;
    sqlMode: string;
}

export interface Identity {
    name: string;
    kind: MysqlObjectKind;
}

export interface ColumnDefinition {
    name: string;
    type: string;
    nullable: boolean;
    defaultValue: string | null;
    extra: string;
    comment: string;
}

export interface ObjectDefinition extends Identity {
    ddl: string;
    columns?: ColumnDefinition[];
    charset?: string;
    collation?: string;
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
    startedAt: string;
    completedAt: string;
    complete: boolean;
    objects: ObjectDefinition[];
}

export const labelKind = (kind: MysqlObjectKind) => kind === "table" ? "表" : "视图";
export const objectKey = ({ kind, name }: Identity) => `${kind}:${name}`;
export const supportedVersion = (version: string) => /^(?:8\.0|8\.4)\.\d+\b/.test(version) && !/mariadb/i.test(version);
