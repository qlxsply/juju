import { sendEvents, subscribePolicy } from "../services/tauri/diagnostics";
import { isDesktop } from "../services/tauri/environment";

type Source = "user" | "shortcut" | "startup" | "scheduler" | "watcher" | "system" | "retry" | "shutdown" | "internal";
export interface Trace {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    operation: string;
    source: Source;
    tool: string;
    window: string;
}
interface Policy { level: number; modules: string[] }
interface Entry {
    at: number;
    trace: Trace;
    event: string;
    durationMs: number;
    thresholdMs: number;
    detail: boolean;
    info?: boolean;
    errorCode?: string;
    count?: number;
}
declare global {
    interface Window {
        __JUJU_LOG__?: Policy;
        __JUJU_START__?: Trace | null;
    }
}

const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
const desktop = typeof window !== "undefined" && isDesktop();
const query = new URLSearchParams(desktop ? window.location.search : "");
const view = query.get("view") ?? query.get("window") ?? "main";
const owner = query.get("builtin") ?? (view === "settings" ? "settings" : "launcher");
let policy = desktop ? window.__JUJU_LOG__ : undefined;
let opening = desktop ? window.__JUJU_START__ : undefined;
let source: Source | undefined;
const pending: Entry[] = [];
const context: Entry[] = [];
const tasks = new WeakMap<AbortSignal, Trace>();
let timer: number | undefined;
let sequence = crypto.getRandomValues(new Uint32Array(1))[0];

function flush() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    if (pending.length) void sendEvents(pending.splice(0))
        .catch(() => console.error("诊断事件发送失败"));
}

if (desktop) {
    void subscribePolicy<Policy>(next => { policy = next; }).catch(() => console.error("无法订阅日志配置"));
    window.addEventListener("pagehide", flush);
    // Only classify synchronous UI dispatch. Async continuations receive an explicit trace.
    for (const type of ["keydown", "click", "change", "submit"]) {
        window.addEventListener(type, () => {
            source = type === "keydown" ? "shortcut" : "user";
            window.setTimeout(() => { source = undefined; }, 0);
        }, true);
    }
}

export function windowReady() { opening = undefined; }

function id() {
    return Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => alphabet[byte & 31]).join("");
}

export function begin(operation: string, parent?: Trace, origin?: Source, tool?: string): Trace {
    const from = parent ?? (source || origin ? undefined : opening);
    const number = ++sequence & 0x7ffff;
    return {
        traceId: from?.traceId ?? id(),
        spanId: [15, 10, 5, 0].map(shift => alphabet[(number >> shift) & 31]).join(""),
        parentSpanId: from?.spanId,
        window: view, tool: tool ?? parent?.tool ?? owner, operation: parent?.operation ?? operation,
        source: origin ?? from?.source ?? source ?? "internal",
    };
}

function classify(reason: unknown): string {
    const error = reason as { code?: unknown; details?: { code?: unknown } };
    const code = error?.details?.code ?? error?.code;
    if (typeof code === "string" && /^(invalidInput|conflict|busy|stopped|timeout|outcomeUnknown|operationFailed)$/.test(code)) return code;
    if (reason instanceof Error && reason.name === "AbortError") return "cancelled";
    const text = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
    if (/取消|cancel/i.test(text)) return "cancelled";
    if (/not allowed|permission|无权/i.test(text)) return "permissionDenied";
    if (/超时|timeout/i.test(text)) return "timeout";
    if (/冲突|已变更/.test(text)) return "conflict";
    return "operationFailed";
}

// No arbitrary fields, input, SQL, paths, response bodies or raw exceptions cross this boundary.
export function record(trace: Trace, event: string, start: number, thresholdMs = 1000,
    detail = false, failure?: unknown, count?: number) {
    if (!desktop) return;
    const durationMs = Math.max(0, Math.round(performance.now() - start));
    const important = failure !== undefined || durationMs >= thresholdMs;
    const enabled = policy && policy.level >= (detail ? 2 : 1) &&
        (!policy.modules.length || policy.modules.includes(trace.tool) || policy.modules.includes("frontend"));
    if (!important && !enabled && detail) return;
    const entry = { at: Date.now(), trace, event, durationMs, thresholdMs, detail, count,
        errorCode: failure === undefined ? undefined : classify(failure) };
    if (!important && !enabled) {
        if (context.length === 200) context.shift();
        context.push(entry);
        return;
    }
    if (important) {
        for (let i = 0; i < context.length;) {
            if (context[i].trace.traceId === trace.traceId) pending.push(...context.splice(i, 1));
            else i++;
            if (pending.length >= 32) flush();
        }
    }
    pending.push(entry);
    if (important || pending.length >= 32 || event === "start") flush();
    else timer ??= window.setTimeout(flush, 30);
}

// Low-volume user actions that must be visible even when debug logging is off.
export function recordInfo(trace: Trace, event: string) {
    if (!desktop) return;
    pending.push({ at: Date.now(), trace, event, durationMs: 0, thresholdMs: 1000, detail: false, info: true });
    if (pending.length >= 32) flush();
    else timer ??= window.setTimeout(flush, 30);
}

export function traceFor(signal: AbortSignal) { return tasks.get(signal); }

export async function operation<T>(name: string, run: (trace: Trace) => Promise<T>, options: {
    source?: Source; parent?: Trace; signal?: AbortSignal; thresholdMs?: number;
} = {}) {
    const trace = begin(name, options.parent, options.source);
    const start = performance.now();
    if (options.signal) tasks.set(options.signal, trace);
    record(trace, "start", start);
    try {
        const result = await run(trace);
        record(trace, "finish", start, options.thresholdMs);
        return result;
    } catch (error) {
        record(trace, "failed", start, options.thresholdMs, false, error ?? "failed");
        throw error;
    } finally {
        if (options.signal) tasks.delete(options.signal);
    }
}

export async function step<T>(trace: Trace, name: string, run: (child: Trace) => Promise<T>, limit = 1000) {
    const child = begin(name, trace);
    const start = performance.now();
    try {
        const value = await run(child);
        record(child, name, start, limit, false, undefined, Array.isArray(value) ? value.length : undefined);
        return value;
    } catch (error) {
        record(child, name, start, limit, false, error ?? "failed");
        throw error;
    }
}
