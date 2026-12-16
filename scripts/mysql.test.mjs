import assert from "node:assert/strict";
import test from "node:test";
import { compareSnapshots } from "../src/tools/mysql/compare.ts";
import { changeSet } from "../src/tools/mysql/changes.ts";
import { generateDdl } from "../src/tools/mysql/generate-ddl.ts";
import { matchDatabase, matchObjects } from "../src/tools/mysql/matching.ts";
import { sectionDisplay } from "../src/tools/mysql/compare-display.ts";
import { objectProperties } from "../src/tools/mysql/structure.ts";
import { formatConnections, parseConnections } from "../src/tools/mysql/connections.ts";
import { parseTable } from "../src/tools/mysql/ddl.ts";
import { columnDefinitions, foreignKeyDefinitions, indexDefinitions } from "../src/tools/mysql/metadata.ts";

const server = { version: "8.0.45", caseMode: 0, sqlMode: "STRICT_TRANS_TABLES" };
const table = (name, body, options = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4") => ({
    kind: "table", name, ddl: `CREATE TABLE \`${name}\` (${body}) ${options}`, server,
});
const view = (name, ddl) => ({ kind: "view", name, ddl, server });
const snapshot = (schema, objects, extra = {}) => ({
    schema, objects, complete: true, server, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci",
    databaseDdl: `CREATE DATABASE \`${schema}\` /*!40100 DEFAULT CHARACTER SET utf8mb4 */`, ...extra,
});
function plan(a, b) {
    const comparison = compareSnapshots(a, b);
    const groups = changeSet({ comparison, a, b });
    const items = [...groups.values()].flatMap(group => group.items);
    const sql = (filter = () => true) => generateDdl(groups, new Set(items.filter(filter).map(item => item.id)), "stage");
    return { ...comparison, items, sql };
}

test("metadata preserves character overrides, inherited defaults and non-character columns", () => {
    const columns = columnDefinitions([
        ["1", "code", "varchar(24)", "NO", null, "", "", null, null, ""],
        ["2", "note", "text", "YES", null, "", "注释", "latin1", "latin1_bin", ""],
        ["3", "id", "int", "NO", "0", "", "", null, null, ""],
    ], "utf8mb4", "utf8mb4_bin");
    assert.deepEqual(columns.map(c => [c.charset, c.collation]), [
        ["utf8mb4", "utf8mb4_bin"], ["latin1", "latin1_bin"], [null, null],
    ]);
    assert.equal(columns[1].comment, "注释");
    assert.equal(columns[2].defaultValue, "0");
});

test("index metadata groups ordered key parts across pages, including prefixes and expressions", () => {
    const rows = [
        ["200", 200, "ix", "BTREE", 0, "复合索引", "NO", 1, "note", null, 10, "D"],
        ["201", 201, "ix", "BTREE", 0, "复合索引", "NO", 2, "code", null, null, "A"],
        ["202", 202, "fx", "BTREE", 1, "", "YES", 1, null, "lower(`code`)", null, "A"],
    ];
    const [ix, fx] = indexDefinitions(rows);
    assert.deepEqual(ix, { name: "ix", type: "BTREE", unique: true, visible: false, comment: "复合索引", parts: [
        { column: "note", expression: null, prefix: 10, order: "DESC" },
        { column: "code", expression: null, prefix: null, order: "ASC" },
    ] });
    assert.equal(fx.parts[0].expression, "lower(`code`)");
    assert.throws(() => indexDefinitions(rows.slice(1)), /不完整/);
});

test("foreign key metadata keeps both sides of composite references in matching order", () => {
    const [key] = foreignKeyDefinitions([
        ["1", 1, "fk", "tenant", "db", "users", "org", "CASCADE", "NO ACTION"],
        ["2", 2, "fk", "owner", "db", "users", "id", "CASCADE", "NO ACTION"],
    ]);
    assert.deepEqual(key.columns, ["tenant", "owner"]);
    assert.deepEqual(key.referencedColumns, ["org", "id"]);
    assert.equal(key.onUpdate, "CASCADE");
});

test("connection CSV preserves every field, including a quoted password and an empty password", () => {
    const lines = 'id,name,host,port,user,password,database,transport,connectTimeoutSec,readTimeoutSec,hasCaCert,useClientCert\r\n'
        + 'a22a52f4-9975-4f14-ab90-15685626f722,"连接, ""甲""",localhost,3306,root,"中文,\r\n""pass""",,verifyCa,15,120,true,true\r\n'
        + 'a22a52f4-9975-4f14-ab90-15685626f723,test,127.0.0.1,3307,root,,stage,preferred,10,30,false,false\r\n';
    assert.throws(() => parseConnections(lines.replace("verifyCa", "preferred")), /无效/);
    assert.throws(() => parseConnections(lines.replace("15,120", "301,120")), /无效/);
    assert.throws(() => parseConnections(lines.replace("15,120", "15,0")), /无效/);
    const profiles = parseConnections(lines);
    assert.equal(profiles[0].name, '连接, "甲"');
    assert.equal(profiles[0].password, '中文,\r\n"pass"');
    assert.equal(profiles[1].password, "");
    assert.equal(formatConnections(profiles), lines);
    assert.throws(() => parseConnections(`${lines}"unclosed`), /引号/);
    assert.throws(() => parseConnections(lines.replace("test,", '"连接, ""甲""",')), /重复/);
});

test("keeps MySQL expressions and literals intact and ignores the table counter", () => {
    const ddl = table("example", "`id` bigint AUTO_INCREMENT, `note` varchar(20) DEFAULT 'o''h,ai', " +
        "`payload` json, `x` int GENERATED ALWAYS AS ((json_extract(`payload`, '$.x'))) STORED, PRIMARY KEY (`id`)",
    "ENGINE=InnoDB AUTO_INCREMENT=992 DEFAULT CHARSET=utf8mb4").ddl;
    const parsed = parseTable(ddl, "");
    assert.equal(parsed.parts.length, 5);
    assert.match(parsed.parts[1].sql, /DEFAULT 'o''h,ai'/);
    assert.match(parsed.parts[3].sql, /json_extract/);
    assert.doesNotMatch(parsed.options, /AUTO_INCREMENT/);
    assert.throws(() => parseTable(`${ddl}; DROP TABLE unexpected`, ""), /多条 SQL/);
});

test("compares only selected objects, including against a partial or empty selection", () => {
    const a = snapshot("stage", [table("orders", "`id` int")]);
    const b = snapshot("target", [], { complete: false });
    const comparison = plan(a, b);
    assert.equal(comparison.differences.find(row => row.kind === "table").status, "onlyA");
    assert.throws(() => comparison.sql(() => false), /至少选择/);
    assert.match(comparison.sql(), /^DROP TABLE `stage`\.`orders`;/m);
    assert.equal(compareSnapshots(b, a).differences.find(row => row.kind === "table").status, "onlyB");
});

test("same-name objects of different kinds produce a delete followed by a create", () => {
    const a = snapshot("stage", [table("orders", "`id` int")]);
    const b = snapshot("target", [view("orders", "CREATE VIEW `orders` AS SELECT 1 AS `id`")]);
    const comparison = plan(a, b);
    assert.deepEqual(comparison.differences.slice(1).map(row => row.status), ["onlyA", "onlyB"]);
    assert.throws(() => comparison.sql(item => item.id === "object:view:orders"), /同名/);
    const text = comparison.sql();
    assert.ok(text.indexOf("DROP TABLE") < text.indexOf("CREATE VIEW"));
});

test("new tables omit constraints, counters and partitions, views preserve their body", () => {
    const a = snapshot("stage", []);
    const b = snapshot("target", [
        view("names", "CREATE ALGORITHM=UNDEFINED DEFINER=``@`` SQL SECURITY INVOKER VIEW `target`.`names` AS SELECT `t`.`id` FROM `target`.`t`"),
        table("t", "`id` int, CONSTRAINT `external` FOREIGN KEY (`id`) REFERENCES `other`.`t` (`id`), CONSTRAINT `c` CHECK (`id` > 0)",
            "ENGINE=InnoDB AUTO_INCREMENT=123 KEY_BLOCK_SIZE=8 COMMENT='t' /*!50100 PARTITION BY HASH (`id`) PARTITIONS 2 */"),
    ]);
    const text = plan(a, b).sql();
    assert.match(text, /DEFINER=``@`` SQL SECURITY INVOKER VIEW `stage`\.`names` AS SELECT `t`\.`id` FROM `target`\.`t`/);
    assert.match(text, /ENGINE=InnoDB COMMENT='t'/);
    assert.doesNotMatch(text, /FOREIGN|REFERENCES|CHECK|AUTO_INCREMENT|KEY_BLOCK_SIZE|PARTITION/);
});

test("database defaults generate only the chosen properties", () => {
    const a = snapshot("stage", []);
    const b = snapshot("target", [], { collation: "utf8mb4_bin" });
    assert.match(plan(a, b).sql(), /^ALTER DATABASE `stage` COLLATE utf8mb4_bin;/m);
    b.charset = "latin1";
    b.collation = "latin1_bin";
    assert.throws(() => plan(a, b).sql(item => item.name === "默认字符集"), /排序规则/);
});

test("adding and removing fields are both selectable", () => {
    const a = snapshot("stage", [table("t", "`id` int")]);
    const b = snapshot("target", [table("t", "`id` int, `notes` varchar(30) DEFAULT NULL")]);
    a.objects[0].columns = [{ name: "id", type: "int" }];
    b.objects[0].columns = [...a.objects[0].columns, { name: "notes", type: "varchar(30)", defaultValue: null }];
    assert.match(plan(a, b).sql(), /ADD COLUMN `notes` varchar\(30\) DEFAULT NULL AFTER `id`/);
    assert.match(plan(b, a).sql(), /DROP COLUMN `notes`/);
});

test("uses individual snapshot attributes even when identical SQL cannot express the difference", () => {
    const item = { ...table("t", "`price` decimal(10,2)"), columns: [{ name: "price", type: "decimal(10,2)", defaultValue: "0.00" }] };
    const target = { ...item, columns: [{ name: "price", type: "decimal(12,2)", defaultValue: "1.00" }] };
    const result = plan(snapshot("a", [item]), snapshot("b", [target]));
    assert.deepEqual(result.differences[1].properties.map(p => [p.group, p.member, p.name]),
        [["column", "price", "类型"], ["column", "price", "默认值"]]);
    assert.equal(result.items.length, 1);
    assert.throws(() => result.sql(), /定义不足/);
});

test("compact differences keep unchanged cells, single-sided fields and order without inflating counts", () => {
    const make = names => ({ ...table("t", "`version` int"), columns: names.map(name => ({
        name, type: "int", nullable: false, defaultValue: "1",
    })) });
    const a = make(["id", "version", "removed"]);
    const b = make(["version", "id", "added"]);
    b.columns[0].nullable = true;
    b.columns[0].defaultValue = null;
    const fields = objectProperties(a, b).filter(item => item.group === "column");
    const { rows, total, summary } = sectionDisplay(fields, true);
    assert.equal(total, 5);
    assert.deepEqual(summary.map(item => item.name), ["字段顺序"]);
    assert.deepEqual(rows.map(row => [row.name, row.status]), [["version", "changed"], ["removed", "onlyA"], ["added", "onlyB"]]);
    assert.equal(rows[0].cells.get("类型").before, "int");
    assert.equal(rows[0].cells.get("默认值").after, "NULL");
    assert.equal(rows[2].cells.get("类型").after, "int");
    assert.equal(sectionDisplay(fields, false).rows[0].status, "same");
});

test("orders shared columns independently of additions and ignores foreign keys", () => {
    const item = schema => ({ ...table("t", "`a` int, `b` int"), columns: [{ name: "a" }, { name: "b" }],
        foreignKeys: [{ name: "fk", columns: ["a"], referencedSchema: schema, referencedTable: "p", referencedColumns: ["id"] }] });
    const a = snapshot("a", [item("a")]);
    const b = snapshot("b", [item("b")]);
    assert.equal(compareSnapshots(a, b).differences[1].status, "same");
    b.objects[0].columns.splice(1, 0, { name: "c", type: "int" });
    assert.deepEqual(compareSnapshots(a, b).differences[1].properties.map(p => p.name), ["新增"]);
    b.objects[0].columns.reverse();
    b.objects[0].foreignKeys[0].referencedSchema = "external";
    assert.deepEqual(compareSnapshots(a, b).differences[1].properties.map(p => p.name), ["新增", "字段顺序"]);
});

test("view attributes, output fields and body have separate differences", () => {
    const a = snapshot("a", [view("v", "CREATE SQL SECURITY INVOKER VIEW `v` AS SELECT 1 AS `id`")]);
    const b = snapshot("b", [view("v", "CREATE SQL SECURITY DEFINER VIEW `v` AS SELECT 2 AS `id` WITH LOCAL CHECK OPTION")]);
    b.objects[0].columns = [{ name: "id", type: "int" }];
    const result = plan(a, b);
    assert.deepEqual(result.differences[1].properties.map(p => p.name), ["SQL SECURITY", "CHECK OPTION", "新增", "查询正文"]);
    assert.equal(result.differences[1].properties.at(-1).after, "SELECT 2 AS `id`");
    assert.equal(result.items.length, 1);
    assert.match(result.sql(), /CREATE OR REPLACE .*WITH LOCAL CHECK OPTION/);
});

test("primary keys and secondary indexes are independent; check constraints are backup-only", () => {
    const make = (order, visible, enforced) => ({
        ...table("t", "`id` int, PRIMARY KEY (`id` " + order + "), KEY `ix` (`id`)" + (visible ? "" : " INVISIBLE") +
            ", CONSTRAINT `positive` CHECK ((`id` > 0))" + (enforced ? "" : " NOT ENFORCED")),
        columns: [{ name: "id", type: "int" }],
        indexes: [
            { name: "PRIMARY", parts: [{ column: "id", order }] },
            { name: "ix", parts: [{ column: "id" }], visible },
        ],
        checks: [{ name: "positive", clause: "(`id` > 0)", enforced }],
    });
    const a = snapshot("a", [make("ASC", true, true)]);
    const b = snapshot("b", [make("DESC", false, false)]);
    const comparison = plan(a, b);
    assert.deepEqual(comparison.differences[1].properties.map(row => [row.group, row.name]),
        [["primary", "排序方向"], ["index", "可见"]]);
    assert.doesNotMatch(comparison.sql(), /CHECK/);
    assert.match(comparison.sql(item => item.group === "primary"), /DROP PRIMARY KEY.*ADD PRIMARY KEY/s);
    assert.doesNotMatch(comparison.sql(item => item.group === "index"), /PRIMARY/);
});

test("partitions remain visible but do not block other DDL; malformed SQL is reported", () => {
    const a = snapshot("a", [{ ...table("t", "`id` int"), comment: "a" }]);
    const b = snapshot("b", [{ ...table("t", "`id` int", "ENGINE=InnoDB PARTITION BY HASH (`id`) PARTITIONS 2"), comment: "b" }]);
    const result = plan(a, b);
    assert.deepEqual(result.differences[1].properties.map(row => row.name), ["注释", "分区或其他选项"]);
    assert.deepEqual(result.differences[1].notes, []);
    assert.match(result.sql(), /COMMENT = 'b'/);
    assert.doesNotMatch(result.sql(), /PARTITION/);
    b.objects[0].ddl = "CREATE TABLE `t` (";
    const partial = plan(a, b);
    assert.equal(partial.differences[1].incomplete, true);
    assert.equal(partial.differences[1].properties[0].name, "注释");
    assert.equal(partial.items.length, 0);
});

test("orders only shared columns using A definitions and skips unchecked predecessors", () => {
    const a = snapshot("a", [{ ...table("t", "`id` int, `v` int"), columns: [{ name: "id" }, { name: "v", type: "int" }] }]);
    const b = snapshot("b", [{ ...table("t", "`v` bigint, `skip` int, `new` int, `id` int"),
        columns: [{ name: "v", type: "bigint" }, { name: "skip" }, { name: "new" }, { name: "id" }] }]);
    const result = plan(a, b);
    const ordered = result.sql(item => item.name === "字段顺序");
    assert.match(ordered, /MODIFY COLUMN `v` int FIRST/);
    assert.doesNotMatch(ordered, /bigint|`new`|`skip`/);
    assert.match(result.sql(item => item.name === "new"), /ADD COLUMN `new` int AFTER `v`/);
    assert.match(result.sql(item => item.name === "v"), /MODIFY COLUMN `v` bigint;/);
});

test("index dependencies reject incomplete changes in either direction", () => {
    const a = snapshot("a", [{ ...table("t", "`id` int"), columns: [{ name: "id" }], indexes: [] }]);
    const b = snapshot("b", [{ ...table("t", "`id` int, `v` int, KEY `ix` (`v`)"),
        columns: [{ name: "id" }, { name: "v" }], indexes: [{ name: "ix", parts: [{ column: "v" }] }] }]);
    assert.throws(() => plan(a, b).sql(i => i.group === "index"), /依赖字段/);
    assert.throws(() => plan(b, a).sql(i => i.group === "column"), /依赖字段/);
    assert.match(plan(a, b).sql(), /ADD COLUMN.*ADD KEY/s);
});

test("match only unique real database names and intersect object names with their kind", () => {
    const db = { name: "crm-prod", schema: "crm" };
    assert.equal(matchDatabase([db], "crm"), db);
    assert.equal(matchDatabase([db], "crm-prod"), undefined);
    assert.equal(matchDatabase([db, { ...db, name: "second" }], "crm"), undefined);
    assert.deepEqual(matchObjects([table("a"), view("b"), view("v")], [table("a"), table("b"), view("v")]), ["table:a", "view:v"]);
});

test("partition-only tables remain different but contribute no selectable changes", () => {
    const make = count => snapshot("db", [table("t", "`id` int", `ENGINE=InnoDB /*!50100 PARTITION BY HASH(id) PARTITIONS ${count} */`)]);
    const result = plan(make(2), make(3));
    assert.equal(result.differences[1].status, "changed");
    assert.deepEqual(result.differences[1].notes, []);
    assert.equal(result.items.length, 0);
});

test("inherited column collation can change independently of table defaults", () => {
    const make = collation => snapshot("db", [{ ...table("t", "`title` varchar(40) DEFAULT NULL"),
        charset: "utf8mb4", collation, columns: [{ name: "title", type: "varchar(40)", charset: "utf8mb4", collation }] }]);
    const result = plan(make("utf8mb4_bin"), make("utf8mb4_unicode_ci"));
    assert.match(result.sql(item => item.group === "column"), /varchar\(40\) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL;/);
    assert.doesNotMatch(result.sql(item => item.group === "basic"), /MODIFY COLUMN/);
});

test("auto increment requires a selected leading key and primary keys require non-null fields", () => {
    const a = snapshot("a", [{ ...table("t", "`id` int"), columns: [{ name: "id", nullable: true }] }]);
    const b = snapshot("b", [{ ...table("t", "`id` int NOT NULL AUTO_INCREMENT, PRIMARY KEY (`id`)"),
        columns: [{ name: "id", nullable: false, extra: "auto_increment" }], indexes: [{ name: "PRIMARY", parts: [{ column: "id" }] }] }]);
    const result = plan(a, b);
    assert.throws(() => result.sql(i => i.group === "primary"), /空值/);
    assert.throws(() => result.sql(i => i.group === "column"), /自增/);
    assert.match(result.sql(), /AUTO_INCREMENT.*ADD PRIMARY KEY/s);
});
