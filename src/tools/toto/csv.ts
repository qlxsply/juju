import { normalizeWallTime, type TotoHistoryItem, type TotoItem } from "./model";

const common = "事项ID,事项内容,计划时间,提醒时间,创建时间,创建序号";
const activeHeader = `${common},提醒状态,响铃时间,备注`;
const historyHeader = `${common},结束状态,结束时间,备注`;

// A quoted field may contain commas, escaped quotes and multiple physical lines.
function* records(text: string) {
    let pos = text.startsWith("\uFEFF") ? 1 : 0;
    const field = /"((?:[^"]|"")*)"|([^",\r\n]*)/y;
    while (pos < text.length) {
        const row: string[] = [];
        for (;;) {
            field.lastIndex = pos;
            const match = field.exec(text)!;
            row.push(match[1] === undefined ? match[2] : match[1].replace(/""/g, '"'));
            pos = field.lastIndex;
            if (pos === text.length) break;
            const delimiter = text[pos++];
            if (delimiter === ",") continue;
            if (delimiter === "\r" && text[pos] === "\n") pos++;
            if (delimiter !== "\r" && delimiter !== "\n") throw new Error("CSV 引号格式错误");
            break;
        }
        if (row.length !== 1 || row[0] !== "") yield row;
    }
}

function requiredTime(value: string) {
    const time = normalizeWallTime(value);
    if (!time) throw new Error("缺少时间");
    return time;
}

function parse<T>(name: string, text: string, header: string, convert: (fields: string[]) => T): T[] {
    const rows: T[] = [];
    const ids = new Set<string>();
    let foundHeader = false;
    try {
        for (const fields of records(text)) {
            if (fields.length !== 9) throw new Error("应为 9 列");
            if (!foundHeader) {
                if (fields.join(",") !== header) throw new Error("表头不匹配");
                foundHeader = true;
                continue;
            }
            const id = fields[0].toLowerCase();
            if (!id.trim() || ids.has(id)) throw new Error("事项 ID 为空或重复");
            ids.add(id);
            rows.push(convert(fields));
        }
        if (!foundHeader) throw new Error("缺少表头");
    } catch (error) {
        throw new Error(`${name} 第 ${foundHeader ? rows.length + 2 : 1} 条记录：${String(error)}`, { cause: error });
    }
    return rows;
}

function base(fields: string[]) {
    const [id, content, planned, reminder, created, order] = fields;
    if (!content.trim() || !/^\d+$/.test(order) || !Number.isSafeInteger(Number(order))) {
        throw new Error("事项内容或创建序号无效");
    }
    return {
        id, content, planned_at: normalizeWallTime(planned), reminder_at: normalizeWallTime(reminder),
        created_at: requiredTime(created), created_order: Number(order), notes: fields[8],
    };
}

export function parseActive(name: string, text: string): TotoItem[] {
    return parse(name, text, activeHeader, fields => {
        if (!["无提醒", "未提醒", "待确认", "已提醒"].includes(fields[6])) throw new Error("提醒状态无效");
        return { ...base(fields), reminder_status: fields[6], reminded_at: normalizeWallTime(fields[7]) };
    });
}

export function parseHistory(name: string, text: string): TotoHistoryItem[] {
    return parse(name, text, historyHeader, fields => {
        if (!["已完成", "已取消"].includes(fields[6])) throw new Error("结束状态无效");
        return { ...base(fields), end_status: fields[6], ended_at: requiredTime(fields[7]) };
    });
}

function escape(value: string | null) {
    if (value === null) return "";
    if (typeof value !== "string") throw new Error("ToTo 字段类型无效。");
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function encode(header: string, items: readonly (TotoItem | TotoHistoryItem)[]) {
    const lines = items.map(item => {
        const [status, time] = "end_status" in item
            ? [item.end_status, item.ended_at] : [item.reminder_status, item.reminded_at];
        return [item.id, item.content, item.planned_at, item.reminder_at, item.created_at,
            String(item.created_order), status, time, item.notes].map(escape).join(",");
    });
    return `${[header, ...lines].join("\n")}\n`;
}

export const encodeActive = (items: TotoItem[]) => encode(activeHeader, items);
export const encodeHistory = (items: TotoHistoryItem[]) => encode(historyHeader, items);
