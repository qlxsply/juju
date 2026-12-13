import assert from "node:assert/strict";
import test from "node:test";
import { compareSnapshots, renderPlan } from "../src/tools/mysqlschema/compare.ts";
import { formatConnections, parseConnections } from "../src/tools/mysqlschema/connections.ts";
import { parseTable } from "../src/tools/mysqlschema/ddl.ts";

const server = { version: "8.0.45", caseMode: 0, sqlMode: "STRICT_TRANS_TABLES" };
const table = (name, body, options = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4") => ({
    kind: "table", name, ddl: `CREATE TABLE \`${name}\` (${body}) ${options}`, server,
});
const view = (name, ddl) => ({ kind: "view", name, ddl, server });
const snapshot = (schema, objects, extra = {}) => ({
    schema, objects, complete: true, server, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci",
    databaseDdl: `CREATE DATABASE \`${schema}\` /*!40100 DEFAULT CHARACTER SET utf8mb4 */`, ...extra,
});
const options = { schema: "stage" };

test("connection CSV preserves every field, including a quoted password and an empty password", () => {
    const lines = 'id,name,host,port,user,password,database,transport\r\n'
        + 'a22a52f4-9975-4f14-ab90-15685626f722,"连接, ""甲""",localhost,3306,root,"中文,\r\n""pass""",,required\r\n'
        + 'a22a52f4-9975-4f14-ab90-15685626f723,test,127.0.0.1,3307,root,,stage,localOnly\r\n';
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
    const comparison = compareSnapshots(a, b, options);
    assert.equal(comparison.differences.find(row => row.kind === "table").status, "onlyA");
    const step = comparison.steps[0];
    assert.equal(step.risk, "review");
    assert.equal(renderPlan(comparison, new Set(), "stage", "").executable, 0);
    assert.match(renderPlan(comparison, new Set(), "stage", "").text, /^-- DROP TABLE `stage`\.`orders`;/m);
    assert.match(renderPlan(comparison, new Set([step.id]), "stage", "").text, /^DROP TABLE `stage`\.`orders`;/m);
    assert.equal(compareSnapshots(b, a, options).differences.find(row => row.kind === "table").status, "onlyB");
});

test("same-name objects of different kinds produce a delete followed by a create", () => {
    const a = snapshot("stage", [table("orders", "`id` int")]);
    const b = snapshot("target", [view("orders", "CREATE VIEW `orders` AS SELECT 1 AS `id`")]);
    const comparison = compareSnapshots(a, b, options);
    assert.deepEqual(comparison.differences.slice(1).map(row => row.status), ["onlyA", "onlyB"]);
    assert.deepEqual(comparison.steps.map(step => step.id), ["object:table:orders", "object:view:orders"]);
    const { text } = renderPlan(comparison, new Set(["object:table:orders"]), "stage", "");
    assert.ok(text.indexOf("DROP TABLE") < text.indexOf("CREATE VIEW"));
});

test("unmodified view text and foreign key SQL do not require collecting other objects", () => {
    const a = snapshot("stage", []);
    const b = snapshot("target", [
        view("names", "CREATE ALGORITHM=UNDEFINED DEFINER=``@`` SQL SECURITY INVOKER VIEW `target`.`names` AS SELECT `t`.`id` FROM `target`.`t`"),
        table("t", "`id` int, CONSTRAINT `external` FOREIGN KEY (`id`) REFERENCES `other`.`t` (`id`)"),
    ]);
    const comparison = compareSnapshots(a, b, options);
    assert.match(comparison.steps[0].sql, /DEFINER=``@`` SQL SECURITY INVOKER VIEW `stage`\.`names` AS SELECT `t`\.`id` FROM `target`\.`t`/);
    assert.match(comparison.steps[1].sql, /REFERENCES `other`\.`t`/);
    assert.equal(renderPlan(comparison, new Set(), "stage", "").executable, 2);
});

test("empty selections compare database defaults and wait for confirming ALTER DATABASE", () => {
    const a = snapshot("stage", []);
    const b = snapshot("target", [], { collation: "utf8mb4_bin" });
    const preview = compareSnapshots(a, b, { ...options, generate: false });
    assert.equal(preview.differences[0].status, "changed");
    assert.equal(preview.steps.length, 0);
    const comparison = compareSnapshots(a, b, options);
    assert.equal(comparison.steps[0].risk, "review");
    assert.match(renderPlan(comparison, new Set(["database"]), "stage", "").text, /^ALTER DATABASE `stage` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;/m);
});

test("ordinary added columns are ready while removed columns require confirmation", () => {
    const a = snapshot("stage", [table("t", "`id` int")]);
    const b = snapshot("target", [table("t", "`id` int, `notes` varchar(30) DEFAULT NULL")]);
    const add = compareSnapshots(a, b, options).steps[0];
    assert.equal(add.risk, "ready");
    assert.match(add.sql, /ADD COLUMN `notes` varchar\(30\) DEFAULT NULL AFTER `id`/);
    assert.equal(compareSnapshots(b, a, options).steps[0].risk, "review");
});
