import type { MysqlProfile } from "../../sdk/mysql";

const header = ["id", "name", "host", "port", "user", "password", "database", "transport",
    "connectTimeoutSec", "readTimeoutSec", "hasCaCert", "useClientCert"];
const transports = ["verifyIdentity", "verifyCa", "required", "preferred", "disabled"] as const;
export const verifiesCa = (mode: string) => mode === "verifyIdentity" || mode === "verifyCa";
export const allowsClientCert = (mode: string) => verifiesCa(mode) || mode === "required";
const positive = (value: string, max: number) => /^[1-9]\d*$/.test(value) && Number(value) <= max;

export function parseConnections(text: string): MysqlProfile[] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let state: "plain" | "quoted" | "closed" = "plain";
    const finishCell = () => { row.push(cell); cell = ""; state = "plain"; };
    const finishRow = () => { finishCell(); rows.push(row); row = []; };
    for (let at = text.startsWith("\uFEFF") ? 1 : 0; at < text.length; at++) {
        const char = text[at];
        if (state === "quoted") {
            if (char !== '"') cell += char;
            else if (text[at + 1] === '"') { cell += '"'; at++; }
            else state = "closed";
        } else if (char === ",") finishCell();
        else if (char === "\r" || char === "\n") {
            if (char === "\r" && text[at + 1] === "\n") at++;
            finishRow();
        } else if (char === '"' && state === "plain" && !cell) state = "quoted";
        else if (char === '"' || state === "closed") throw new Error(`连接 CSV 第 ${rows.length + 1} 条记录引号无效。`);
        else cell += char;
    }
    if (state === "quoted") throw new Error("连接 CSV 有未闭合的引号。");
    if (row.length || cell || state === "closed") finishRow();
    const columns = rows.shift();
    if (!columns || columns.length !== header.length || !columns.every((name, index) => name === header[index])) {
        throw new Error("连接 CSV 表头无效。");
    }
    const ids = new Set<string>();
    const names = new Set<string>();
    return rows.map((values, index) => {
        const [id, name, host, port, user, password, database, mode, connect, read, ca, client] = values;
        const transport = transports.find(value => value === mode);
        if (values.length !== header.length || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
            || ids.has(id.toLowerCase()) || !name.trim() || names.has(name.trim().toLowerCase()) || !host || /\s/.test(host)
            || !user.trim() || !positive(port, 65535) || !transport || !positive(connect, 300) || !positive(read, 3600)
            || ![ca, client].every(value => value === "true" || value === "false")
            || (ca === "true" && !verifiesCa(mode)) || (client === "true" && !allowsClientCert(mode))) {
            throw new Error(`连接 CSV 第 ${index + 2} 条记录字段无效或重复。`);
        }
        ids.add(id.toLowerCase());
        names.add(name.trim().toLowerCase());
        return {
            name, password, revision: crypto.randomUUID(),
            config: { id, host, port: Number(port), user, database: database || undefined, transport,
                connectTimeoutSec: Number(connect), readTimeoutSec: Number(read), hasCaCert: ca === "true",
                useClientCert: client === "true", intervalMs: 30_000, consecutiveFailures: 2 },
        };
    });
}

export function formatConnections(profiles: MysqlProfile[]) {
    const quote = (value: string) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    const rows = profiles.map(({ name, config, password }) => [
        config.id, name, config.host, String(config.port), config.user, password, config.database ?? "", config.transport,
        String(config.connectTimeoutSec), String(config.readTimeoutSec), String(config.hasCaCert), String(config.useClientCert),
    ].map(quote).join(","));
    return [header.join(","), ...rows].join("\r\n") + "\r\n";
}
