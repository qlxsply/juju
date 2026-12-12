import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";

function describe(value: unknown): string {
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}

function trace(message: string): void {
    void tauriInvoke("log_frontend_debug", { message }).catch((error: unknown) => {
        console.error("无法记录调试日志", error);
    });
}

export function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
    const stack = new Error(`调用 ${command}`).stack ?? "";
    trace(`命令开始 名称=${command} 参数=${describe(args)}`);
    return tauriInvoke<T>(command, args, options).then((result) => {
        trace(`命令完成 名称=${command} 参数=${describe(args)} 结果=${describe(result)}`);
        return result;
    }, (reason: unknown) => {
        const errorStack = reason instanceof Error ? `${reason.stack ?? ""}\n${stack}` : stack;
        void tauriInvoke("log_frontend_error", {
            message: `命令 ${command} 失败: ${reason instanceof Error ? reason.message : describe(reason)}`,
            stack: errorStack,
        }).catch((error: unknown) => console.error("无法记录命令错误", error));
        throw reason;
    });
}
