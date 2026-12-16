import type { ObjectDefinition } from "./model.ts";

type TokenKind = "word" | "identifier" | "literal" | "symbol" | "executable";
interface Token { kind: TokenKind; raw: string; start: number; end: number }
export const ident = (name: string) => `\`${name.replaceAll("`", "``")}\``;
export const qualified = (schema: string, name: string) => `${ident(schema)}.${ident(name)}`;

function tokens(sql: string, mode = ""): Token[] {
    const output: Token[] = [];
    const noEscapes = mode.split(",").includes("NO_BACKSLASH_ESCAPES");
    const ansi = mode.split(",").includes("ANSI_QUOTES");
    for (let i = 0; i < sql.length;) {
        const start = i;
        const char = sql[i];
        if (/\s/.test(char)) { i++; continue; }
        let kind: TokenKind = "symbol";
        if (sql.startsWith("/*", i)) {
            const end = sql.indexOf("*/", i + 2);
            if (end < 0) throw new Error("DDL 注释未闭合。");
            i = end + 2;
            if (sql[start + 2] !== "!" && sql[start + 2] !== "+") continue;
            kind = "executable";
        } else if (char === "#" || /^--(?:\s|$)/.test(sql.slice(i, i + 3))) {
            const end = sql.indexOf("\n", i);
            i = end === -1 ? sql.length : end + 1;
            continue;
        } else if (char === "`" || char === "'" || char === '"') {
            kind = char === "`" || (char === '"' && ansi) ? "identifier" : "literal";
            let closed = false;
            i++;
            while (i < sql.length) {
                if (kind === "literal" && sql[i] === "\\" && !noEscapes) { i += 2; continue; }
                if (sql[i] === char) {
                    i++;
                    if (sql[i] !== char) { closed = true; break; }
                }
                i++;
            }
            if (!closed) throw new Error("DDL 引用未闭合。");
        } else if (/[\w$\u0080-\uFFFF]/.test(char)) {
            kind = "word";
            while (i < sql.length && /[\w$\u0080-\uFFFF]/.test(sql[i])) i++;
        } else {
            i++;
        }
        output.push({ kind, raw: sql.slice(start, i), start, end: i });
    }
    return output;
}

const word = (token?: Token) => token?.kind === "word" ? token.raw.toUpperCase() : "";
function name(token?: Token): string {
    if (token?.kind === "identifier") return token.raw.slice(1, -1).replaceAll(token.raw[0].repeat(2), token.raw[0]);
    if (token?.kind === "word") return token.raw;
    throw new Error("DDL 缺少可识别的标识符。");
}
const isName = (token?: Token) => token?.kind === "identifier" || token?.kind === "word";

export function expressionColumns(expression: string, columns: Set<string>, mode: string) {
    const lex = tokens(expression, mode);
    return lex.filter((token, index) => isName(token) && lex[index + 1]?.raw !== "(")
        .map(name).filter(column => columns.has(column));
}

// SHOW CREATE can omit an inherited character set. A partial ALTER may use a
// different table default, so make the effective column attributes explicit.
export function columnSql(sql: string, mode: string, charset?: string | null, collation?: string | null) {
    if (!charset || !collation) return sql;
    if (!/^\w+$/.test(charset) || !/^\w+$/.test(collation)) throw new Error("字段字符集或排序规则无效。");
    const lex = tokens(sql, mode);
    let end = 1;
    if (lex[2]?.raw === "(") {
        end = lex.findIndex(token => token.raw === ")");
        if (end < 0) throw new Error("无法解析字段类型。");
    }
    let next = end + 1;
    if (word(lex[next]) === "CHARACTER" && word(lex[next + 1]) === "SET") next += 3;
    if (word(lex[next]) === "COLLATE") next += 2;
    return `${sql.slice(0, lex[end].end)} CHARACTER SET ${charset} COLLATE ${collation}${sql.slice(lex[next - 1].end)}`;
}

function normalized(parts: Token[]) {
    // Preserve literal and identifier case. SHOW CREATE already normalizes keyword spelling.
    return JSON.stringify(parts.map(token => [token.kind, token.kind === "identifier" ? name(token) : token.raw]));
}

type PartKind = "column" | "primary" | "index" | "foreign" | "check";
export interface TablePart {
    kind: PartKind;
    name: string;
    sql: string;
    fingerprint: string;
}

function tablePart(sql: string, parts: Token[]): TablePart {
    const first = word(parts[0]);
    const source = sql.slice(parts[0].start, parts.at(-1)!.end);
    let kind: PartKind;
    let key: string;
    if (parts[0].kind === "identifier") {
        kind = "column";
        key = name(parts[0]);
    } else if (first === "PRIMARY" && word(parts[1]) === "KEY") {
        kind = "primary";
        key = "PRIMARY";
    } else if (["KEY", "INDEX"].includes(first) || ["KEY", "INDEX"].includes(word(parts[1]))
        && ["UNIQUE", "FULLTEXT", "SPATIAL"].includes(first)) {
        kind = "index";
        key = name(parts[["KEY", "INDEX"].includes(first) ? 1 : 2]);
    } else if (first === "CONSTRAINT") {
        key = name(parts[1]);
        if (word(parts[2]) === "FOREIGN") {
            kind = "foreign";
        } else if (word(parts[2]) === "CHECK") kind = "check";
        else throw new Error("存在无法解析的表约束。");
    } else {
        throw new Error("存在无法解析的表定义子句。");
    }
    return { kind, name: key, sql: source, fingerprint: normalized(parts) };
}

export function parseTable(ddl: string, mode: string) {
    const lex = tokens(ddl, mode);
    verifySingleStatement(lex);
    if (word(lex[0]) !== "CREATE" || word(lex[1]) !== "TABLE") throw new Error("不是标准 SHOW CREATE TABLE 定义。");
    const open = lex.findIndex(token => token.raw === "(");
    if (open < 3) throw new Error("缺少表定义。");
    const result: TablePart[] = [];
    let depth = 0;
    let start = open + 1;
    let close = -1;
    for (let i = start; i < lex.length; i++) {
        if (!depth && [",", ")"].includes(lex[i].raw)) {
            result.push(tablePart(ddl, lex.slice(start, i)));
            start = i + 1;
            if (lex[i].raw === ")") { close = i; break; }
        } else if (lex[i].raw === "(") depth++;
        else if (lex[i].raw === ")") depth--;
    }
    if (close < 0) throw new Error("表定义未闭合。");
    const remainder = lex.slice(close + 1).filter(token => token.raw !== ";");
    // The next AUTO_INCREMENT value is data state; leave it out of structure and new tables.
    const counter = remainder.findIndex((token, i) => word(token) === "AUTO_INCREMENT"
        && remainder[i + 1]?.raw === "=" && /^\d+$/.test(remainder[i + 2]?.raw ?? ""));
    const beforeCounter = counter < 0 ? remainder : remainder.slice(0, counter);
    const afterCounter = counter < 0 ? [] : remainder.slice(counter + 3);
    const options = [...beforeCounter, ...afterCounter];
    const span = (parts: Token[]) => parts.length ? ddl.slice(parts[0].start, parts.at(-1)!.end) : "";
    // SHOW CREATE also includes options not exposed by the table metadata query.
    const extra = new Map<string, string>();
    const standard = new Map<string, string>();
    for (let i = 0; i < options.length;) {
        if (word(options[i]) === "DEFAULT" && word(options[i + 1]) === "CHARSET") i++;
        const key = word(options[i]);
        if (!key || options[i + 1]?.raw !== "=" || !options[i + 2]) {
            extra.set("分区或其他选项", span(options.slice(i)));
            break;
        }
        const target = ["ENGINE", "CHARSET", "COLLATE", "ROW_FORMAT", "COMMENT"].includes(key) ? standard : extra;
        target.set(key, options[i + 2].raw);
        i += 3;
    }
    return { parts: result, options: [span(beforeCounter), span(afterCounter)].filter(Boolean).join(" "), fingerprint: normalized(options), extra, standard };
}

export function stableDefinition(ddl: string, kind: ObjectDefinition["kind"], sqlMode: string) {
    if (kind === "view") return ddl;
    try {
        const table = parseTable(ddl, sqlMode);
        return JSON.stringify([table.parts.map(part => part.fingerprint), table.fingerprint]);
    } catch {
        return ddl;
    }
}

export function databaseDefaults(ddl: string) {
    const lex = tokens(ddl);
    verifySingleStatement(lex);
    if (word(lex[0]) !== "CREATE" || !["DATABASE", "SCHEMA"].includes(word(lex[1]))) throw new Error("不是标准数据库定义。");
    const start = word(lex[2]) === "IF" ? 6 : 3;
    const options = lex.slice(start).flatMap(token => token.kind === "executable" && token.raw.startsWith("/*!")
        ? tokens(token.raw.slice(3, -2).replace(/^\d+\s+/, "")) : [token]);
    const option = (key: string, offset: number) => {
        const at = options.findIndex(token => word(token) === key);
        if (at < 0) return undefined;
        let token = options[at + offset];
        if (token?.raw === "=") token = options[at + offset + 1];
        return token;
    };
    const charset = option("CHARACTER", 2)?.raw ?? option("CHARSET", 1)?.raw;
    const collation = option("COLLATE", 1)?.raw;
    const encryption = option("ENCRYPTION", 1)?.raw;
    if (!charset) throw new Error("无法解析数据库字符集。");
    if (!/^[\w]+$/.test(charset) || collation && !/^[\w]+$/.test(collation)
        || encryption && !/^'[NY]'$/i.test(encryption)) throw new Error("数据库默认属性无效。");
    return { charset, collation, encryption };
}

export function viewDefinition(ddl: string, mode: string) {
    const lex = tokens(ddl, mode);
    verifySingleStatement(lex);
    const view = lex.findIndex(token => word(token) === "VIEW");
    if (word(lex[0]) !== "CREATE" || view < 1 || !isName(lex[view + 1])) throw new Error("视图定义无效。");
    const start = lex[view + 1];
    const end = lex[view + 2]?.raw === "." ? lex[view + 3] : start;
    if (!isName(end)) throw new Error("视图名称无效。");
    const attrs = ddl.slice(lex[0].end, start.start);
    const body = ddl.slice(end.end).trimEnd().replace(/;$/, "");
    const query = tokens(body, mode);
    const as = query.findIndex(token => word(token) === "AS");
    if (as < 0) throw new Error("视图缺少查询体。");
    const check = word(query.at(-2)) === "CHECK" && word(query.at(-1)) === "OPTION"
        ? query.map(word).lastIndexOf("WITH") : -1;
    const prefix = lex.slice(1, view);
    const algorithm = prefix.findIndex(token => word(token) === "ALGORITHM");
    const definer = prefix.findIndex((token, i) => word(token) === "DEFINER" && prefix[i + 1]?.raw === "=");
    const security = prefix.findIndex(token => word(token) === "SECURITY");
    const fields = {
        ALGORITHM: algorithm < 0 ? "UNDEFINED" : prefix[algorithm + 2]?.raw,
        DEFINER: definer < 0 ? undefined : prefix.slice(definer + 2, security < 0 ? undefined : security - 1).map(t => t.raw).join(""),
        "SQL SECURITY": security < 0 ? "DEFINER" : prefix[security + 1]?.raw,
        "CHECK OPTION": check < 0 ? "无" : check === query.length - 3 ? "CASCADED" : word(query[check + 1]),
    };
    const select = query.slice(as + 1, check < 0 ? undefined : check);
    if (!select.length) throw new Error("视图缺少查询体。");
    return { attrs, body, fields, query: body.slice(select[0].start, select.at(-1)!.end), fingerprint: normalized(select) };
}

function verifySingleStatement(lex: Token[]) {
    if (lex.some((token, index) => token.raw === ";" && index !== lex.length - 1)) {
        throw new Error("定义包含多条 SQL，无法安全生成迁移语句。");
    }
}
