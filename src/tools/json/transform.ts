// Offsets refer to UTF-16 code units, just like Monaco. Keep scalar tokens verbatim:
// converting a numeric token to Number loses information before it can be formatted.
interface Field { name: string; start: number; end: number }
interface Value {
    start: number;
    end: number;
    key?: Field;
    children?: Value[];
}
export interface Span { start: number; end: number }
interface Budget { characters: number; nodes: number }
const capacity = 16 * 1024 * 1024;
const maxDepth = 256;
const limits = (): Budget => ({ characters: capacity * 2, nodes: 500_000 });
const whitespace = /[ \r\n\t]*/y;
const scalar = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?|true|false|null/y;
const escape = /(?:["\\/bfnrt]|u[\da-fA-F]{4})/y;

function parse(source: string, budget: Budget, duplicates: Span[], initialDepth = 0) {
    if (source.length > capacity || (budget.characters -= source.length) < 0) {
        throw new Error("JSON 超出解析容量，已停止处理。");
    }
    let pos = 0;
    function skip() {
        whitespace.lastIndex = pos;
        whitespace.test(source);
        pos = whitespace.lastIndex;
    }
    function invalid(): never {
        throw new SyntaxError(`JSON 格式错误，位置 ${pos + 1}。`);
    }
    function token() {
        if (source[pos] === '"') {
            pos++;
            while (pos < source.length) {
                if (source.charCodeAt(pos) < 32) invalid();
                const character = source[pos++];
                if (character === '"') return;
                if (character === "\\") {
                    escape.lastIndex = pos;
                    if (!escape.test(source)) invalid();
                    pos = escape.lastIndex;
                }
            }
            invalid();
        }
        scalar.lastIndex = pos;
        if (!scalar.test(source)) invalid();
        pos = scalar.lastIndex;
    }
    function read(depth: number): Value {
        if (depth > maxDepth || --budget.nodes < 0) throw new Error("JSON 层级或节点数量超出限制。");
        const start = pos;
        const object = source[pos] === "{";
        if (!object && source[pos] !== "[") {
            token();
            return { start, end: pos };
        }
        const close = object ? "}" : "]";
        const names = object ? new Set<string>() : undefined;
        const children: Value[] = [];
        pos++;
        skip();
        while (source[pos] !== close) {
            if (children.length) {
                if (source[pos] !== ",") invalid();
                pos++;
                skip();
            }
            let key: Field | undefined;
            if (names) {
                if (source[pos] !== '"') invalid();
                const offset = pos;
                token();
                const name: string = JSON.parse(source.slice(offset, pos));
                key = { name, start: offset, end: pos };
                if (names.has(name)) duplicates.push({ start: offset, end: pos });
                names.add(name);
                skip();
                if (source[pos] !== ":") invalid();
                pos++;
                skip();
            }
            const child = read(depth + 1);
            child.key = key;
            children.push(child);
            skip();
        }
        return { start, end: ++pos, children };
    }
    skip();
    const root = read(initialDepth);
    skip();
    if (pos !== source.length) invalid();
    return root;
}

export function inspect(source: string) {
    const duplicates: Span[] = [];
    try {
        parse(source, limits(), duplicates);
        return { duplicates, error: "" };
    } catch (error) {
        return { duplicates, error: String(error instanceof Error ? error.message : error) };
    }
}

export type Transform = "Format" | "Minify" | "SortAsc" | "SortDesc" | "DecodeAll" | "DecodeOnce"
    | "Serialize" | "Deserialize" | "CopySerialized" | "CopyMinified" | "CopyPath" | "CopyKey" | "CopyValue" | "Structure";
export interface Request {
    source: string;
    action: Transform;
    indent: number;
    selection?: Span;
    cursor?: number;
    eol?: string;
}

function locate(source: string, root: Value, selection?: Span, cursor?: number) {
    let node = root;
    let path = "$";
    if (selection || cursor !== undefined) {
        let start = selection?.start ?? cursor!;
        let end = selection?.end ?? start;
        if (selection) {
            while (start < end && /\s/.test(source[start])) start++;
            while (end > start && /\s/.test(source[end - 1])) end--;
        }
        while (node.children) {
            const index = node.children.findIndex(n => (n.key?.start ?? n.start) <= start && n.end >= end);
            if (index < 0) break;
            node = node.children[index];
            const key = node.key?.name;
            path += key === undefined ? `[${index}]` : /^[a-zA-Z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
        }
        if (selection && (start !== node.start || end !== node.end)) throw new Error("请选中一个完整的 JSON 值。");
    }
    return { node, path };
}

// Normalize equivalent decimal spellings for comparison only, without expanding exponents.
function decimal(raw: string) {
    const [mantissa, exponent = "0"] = raw.split(/[eE]/);
    const [integer, fraction = ""] = mantissa.replace(/^-/, "").split(".");
    const digits = (integer + fraction).replace(/^0+/, "");
    if (!digits) return "0";
    if (exponent.length > 1024) throw new Error("数字指数过长，无法进行结构对比。");
    let length = digits.length;
    while (digits[length - 1] === "0") length--;
    const significant = digits.slice(0, length);
    const power = BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length);
    const sign = raw.startsWith("-") ? "-" : "";
    if (power >= 0 && power <= 20) return sign + significant + "0".repeat(Number(power));
    if (power < 0 && power >= -20) {
        const dot = significant.length + Number(power);
        return sign + (dot > 0 ? `${significant.slice(0, dot)}.${significant.slice(dot)}` : `0.${"0".repeat(-dot)}${significant}`);
    }
    return `${sign}${significant}e${power}`;
}

export function transform({ source, action, indent, selection, cursor, eol = "\n" }: Request) {
    const budget = limits();
    const duplicates: Span[] = [];
    const root = parse(source, budget, duplicates);
    const { node, path } = locate(source, root, selection, cursor);
    const scoped = !!selection || cursor !== undefined;
    const start = scoped ? node.start : 0;
    const end = scoped ? node.end : source.length;
    const result = (text: string, message = "") => {
        if (text.length > capacity) throw new Error("转换结果过大，已停止处理。");
        // Check the complete document against the desktop host's UTF-8 byte limit.
        if (!action.startsWith("Copy") && action !== "Structure") {
            const document = source.slice(0, start) + text + source.slice(end);
            if (document.length > capacity / 3 && new TextEncoder().encode(document).length > capacity) {
                throw new Error("转换后文档超过 16 MiB，已保留原文。");
            }
        }
        return { text, start, end, message };
    };
    const raw = source.slice(node.start, node.end);
    if (action === "CopyPath") return result(path);
    if (action === "CopyKey") {
        if (!node.key) throw new Error("当前值没有键名。");
        return result(node.key.name);
    }
    if (action === "CopyValue") return result(raw.startsWith('"') ? JSON.parse(raw) : raw);
    if (duplicates.some(d => d.start >= start && d.end <= end)) throw new Error("存在重复键，请先处理标记的字段。");

    const structure = action === "Structure";
    const serialize = action === "Serialize" || action === "CopySerialized";
    const compact = serialize || action === "Minify" || action === "CopyMinified";
    const sort = structure || action === "SortAsc" || action === "SortDesc";
    const decode = action === "DecodeAll" || action === "DecodeOnce";
    const prefix = scoped ? source.slice(source.lastIndexOf("\n", start - 1) + 1, start).match(/^[ \t]*/)?.[0] ?? "" : "";
    const pieces: string[] = [];
    let remaining = capacity;
    let count = 0, deepest = 0, skipped = 0;
    function write(text: string) {
        if ((remaining -= text.length) < 0) throw new Error("转换结果过大，已停止处理。");
        pieces.push(text);
    }
    function newline(depth: number) {
        if (!compact) {
            write(eol);
            write(prefix);
            write(" ".repeat(depth * indent));
        }
    }
    function nested(token: string, depth: number, layers: number) {
        let candidate = token;
        let first = "";
        for (let n = 1; ; n++) {
            const text: string = JSON.parse(candidate);
            if (!/^[ \r\n\t]*["[{]/.test(text)) return false;
            if (layers + n > 32) throw new Error("连续解码超过 32 层，已停止处理。");
            const repeated: Span[] = [];
            let inner: Value;
            try {
                inner = parse(text, budget, repeated, depth);
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                skipped++;
                return false;
            }
            if (repeated.length) throw new Error("嵌套 JSON 存在重复键，已停止转换。");
            if (n === 1) first = text;
            if (inner.children) {
                count++;
                const next = layers + (action === "DecodeOnce" ? 1 : n);
                deepest = Math.max(deepest, next);
                if (action === "DecodeOnce" && n > 1) write(first.trim());
                else render(text, inner, depth, next);
                return true;
            }
            if (text[inner.start] !== '"') return false;
            candidate = text.slice(inner.start, inner.end);
        }
    }
    function render(text: string, value: Value, depth: number, layers: number) {
        const children = value.children;
        if (!children) {
            const token = text.slice(value.start, value.end);
            if (token.startsWith('"')) {
                if (decode && (action === "DecodeAll" || layers === 0) && nested(token, depth, layers)) return;
                write(structure ? JSON.stringify(JSON.parse(token)) : token);
            } else write(structure && /^[-\d]/.test(token) ? decimal(token) : token);
            return;
        }
        if (sort && children[0]?.key) {
            const direction = action === "SortDesc" ? -1 : 1;
            children.sort((a, b) => a.key!.name === b.key!.name ? 0 : a.key!.name < b.key!.name ? -direction : direction);
        }
        write(text[value.start]);
        children.forEach((child, index) => {
            if (index) write(",");
            newline(depth + 1);
            if (child.key) {
                write(structure ? JSON.stringify(child.key.name) : text.slice(child.key.start, child.key.end));
                write(compact ? ":" : ": ");
            }
            render(text, child, depth + 1, layers);
        });
        if (children.length) newline(depth);
        write(text[value.end - 1]);
    }
    if (action === "Deserialize") {
        if (!raw.startsWith('"')) throw new Error("请选择包含 JSON 的字符串。");
        const text: string = JSON.parse(raw);
        const inner = parse(text, budget, duplicates);
        if (duplicates.length) throw new Error("字符串中的 JSON 存在重复键。");
        render(text, inner, 0, 0);
    } else render(source, node, 0, 0);
    if (decode) {
        const message = count ? `已解析 ${count} 个嵌套值，最深 ${deepest} 层` : "未发现可解析的嵌套 JSON";
        return result(count ? pieces.join("") : source.slice(start, end), message + (skipped ? `，跳过 ${skipped} 个格式异常的值` : ""));
    }
    const output = pieces.join("");
    return result(serialize ? JSON.stringify(output) : output);
}
