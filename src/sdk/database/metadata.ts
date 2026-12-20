import type { SqlResult, MysqlMetadataRequest, MysqlObjectKind } from "./mysql";

type Page = SqlResult & { next?: string };
type Fetch = (request: MysqlMetadataRequest) => Promise<Page>;
type Target = { schema: string; name: string };

function invalid(field: string): never {
    throw new Error(`MySQL 元数据字段无效：${field}`);
}

function records(page: Page) {
    if (!Array.isArray(page.rows) || !Array.isArray(page.columns)) invalid("rows/columns");
    const names = page.columns.map(name => typeof name === "string" ? name.toLowerCase() : invalid("columns"));
    const positions = new Map(names.map((name, i) => [name, i]));
    if (positions.size !== names.length) invalid("重复列名");
    return page.rows.map(row => {
        if (!Array.isArray(row) || row.length !== names.length) invalid("行长度");
        const value = (name: string) => row[positions.get(name) ?? invalid(name)];
        const text = (name: string): string => {
            const v = value(name);
            return typeof v === "string" ? v : invalid(name);
        };
        const integer = (name: string) => {
            const v = value(name);
            if (typeof v !== "number" && !(typeof v === "string" && /^\d+$/.test(v))) invalid(name);
            return Number.isSafeInteger(Number(v)) ? Number(v) : invalid(name);
        };
        const choice = <T extends string>(name: string, ...options: T[]) =>
            options.find(option => option === text(name)) ?? invalid(name);
        return {
            text, integer, choice,
            optional: (name: string) => value(name) === null ? null : text(name),
            optionalNumber: (name: string) => value(name) === null ? null : integer(name),
            yes: (name: string) => choice(name, "YES", "NO") === "YES",
            kind: (): MysqlObjectKind => choice("table_type", "BASE TABLE", "VIEW") === "VIEW" ? "view" : "table",
        };
    });
}

type RecordFields = ReturnType<typeof records>[number];

export function metadataReader(fetch: Fetch) {
    async function one(request: MysqlMetadataRequest) {
        const rows = records(await fetch(request));
        if (rows.length !== 1) invalid(request.kind);
        return rows[0];
    }

    async function pages<T>(request: Extract<MysqlMetadataRequest, { after?: string }>, map: (row: RecordFields) => T) {
        const result: T[] = [];
        const cursors = new Set<string>();
        let after: string | undefined;
        do {
            const page = await fetch({ ...request, after });
            const rows = records(page);
            after = page.next;
            if (after !== undefined) {
                if (typeof after !== "string" || !after || !rows.length || cursors.has(after)) invalid("分页游标");
                cursors.add(after);
            }
            result.push(...rows.map(map));
        } while (after !== undefined);
        return result;
    }

    return {
        version: async () => (await one({ kind: "version" })).text("server_version"),
        tlsVersion: async () => (await one({ kind: "tlsVersion" })).text("value"),
        async server() {
            const row = await one({ kind: "server" });
            const caseMode = row.integer("case_mode");
            if (![0, 1, 2].includes(caseMode)) invalid("lower_case_table_names");
            return { version: row.text("server_version"), caseMode, sqlMode: row.text("sql_mode"), id: row.text("server_id") };
        },
        schemas: () => pages({ kind: "schemas" }, row => row.text("schema_name")),
        objects: (schema: string) => pages({ kind: "objects", schema }, row => ({
            name: row.text("table_name"), kind: row.kind(), comment: row.optional("table_comment") ?? "",
        })),
        async database(schema: string) {
            const databaseDdl = (await one({ kind: "database", schema })).text("create database");
            const row = await one({ kind: "databaseDefaults", schema });
            return { databaseDdl, charset: row.text("default_character_set_name"), collation: row.text("default_collation_name") };
        },
        async ddl(target: Target, object: MysqlObjectKind) {
            return (await one({ kind: "object", ...target, object })).text(`create ${object}`);
        },
        async properties(target: Target) {
            const row = await one({ kind: "objectProperties", ...target });
            const kind = row.kind();
            const view = kind === "view";
            return {
                kind, comment: row.optional("table_comment") ?? "",
                charset: row.optional(view ? "character_set_client" : "character_set_name"),
                collation: row.optional(view ? "collation_connection" : "table_collation"),
                engine: view ? null : row.text("engine"), rowFormat: view ? null : row.text("row_format"),
            };
        },
        columns: (target: Target) => pages({ kind: "columns", ...target }, row => ({
            name: row.text("column_name"), type: row.text("column_type"), nullable: row.yes("is_nullable"),
            defaultValue: row.optional("column_default"), extra: row.text("extra"), comment: row.text("column_comment"),
            charset: row.optional("character_set_name"), collation: row.optional("collation_name"),
            generationExpression: row.optional("generation_expression") ?? "",
        })),
        indexes: (target: Target) => pages({ kind: "indexes", ...target }, row => {
            const direction = row.optional("collation");
            const nonUnique = row.integer("non_unique");
            if (nonUnique !== 0 && nonUnique !== 1) invalid("non_unique");
            if (direction !== null && direction !== "A" && direction !== "D") invalid("collation");
            return {
                name: row.text("index_name"), type: row.text("index_type"), unique: nonUnique === 0,
                comment: row.text("index_comment"), visible: row.yes("is_visible"), position: row.integer("seq_in_index"),
                column: row.optional("column_name"), expression: row.optional("expression"), prefix: row.optionalNumber("sub_part"),
                order: direction === "A" ? "ASC" as const : direction === "D" ? "DESC" as const : null,
            };
        }),
        foreignKeys: (target: Target) => pages({ kind: "foreignKeys", ...target }, row => ({
            name: row.text("constraint_name"), column: row.text("column_name"), referencedSchema: row.text("referenced_table_schema"),
            referencedTable: row.text("referenced_table_name"), referencedColumn: row.text("referenced_column_name"),
            onUpdate: row.text("update_rule"), onDelete: row.text("delete_rule"),
        })),
        checks: (target: Target) => pages({ kind: "checks", ...target }, row => ({
            name: row.text("constraint_name"), clause: row.text("check_clause"), enforced: row.yes("enforced"),
        })),
    };
}

export type MetadataReader = ReturnType<typeof metadataReader>;
