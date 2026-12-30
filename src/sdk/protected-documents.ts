import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { isDesktop } from "../services/tauri/environment";
import { invoke } from "../services/tauri/invoke";
import { cryptoClient, type Source } from "./crypto";

export interface Policy {
  lockOnBlur: boolean;
  lockOnMinimize: boolean;
}
export interface Receipt {
  operation: string;
  remainingMs: number;
  ttlSeconds: number;
  deadline: number;
}
function timestamp(receipt: Omit<Receipt, "deadline">): Receipt {
  return { ...receipt, deadline: Date.now() + receipt.remainingMs };
}
export type ClipEvent = {
  operation: string;
  state: "cleared" | "replaced" | "cleanupFailed";
};
const messages: Record<string, string> = {
  password: "主密码错误或验证信息已损坏。",
  input: "输入内容无效。",
  denied: "操作未获授权。",
  invalid: "文件格式不支持或内容已损坏，已停止操作。",
  conflict: "文件或草稿版本已变化，请重新打开核对。",
  stopped: "文档已关闭，请重新打开。",
  busy: "正在处理其他操作，请稍后重试。",
  clipboardUnavailable: "未能写入剪贴板，请重试。",
  random: "安全随机源不可用。",
  protection: "剪贴板保护不可用，未发布明文。",
  io: "文件操作失败，请检查空间和目录权限。",
  unknown: "提交结果不明，请重新打开文件核实，勿重复写入。",
};
export class DocumentError extends Error {
  constructor(readonly code: string) {
    super(messages[code] ?? "操作失败，请检查文档状态。");
  }
}
export function onProtectedEvent<T>(
  event: "protected:closed" | "sensitive-clipboard:changed",
  handler: (value: T) => void,
) {
  if (!isDesktop()) return () => {};
  const subscription = getCurrentWebviewWindow().listen<T>(
    event,
    ({ payload }) => handler(payload),
  );
  return () => {
    void subscription.then((stop) => stop());
  };
}
async function call<T>(
  op: string,
  params: object = {},
  documentHandle?: string,
  diskRevision?: string | null,
): Promise<T> {
  if (!isDesktop()) throw new Error("请在 JuJu 桌面端操作加密文件。");
  try {
    return await invoke<T>("protected_document", {
      instance: new URLSearchParams(location.search).get("instance"),
      documentHandle,
      diskRevision,
      request: { op, ...params },
    });
  } catch (error) {
    throw new DocumentError(typeof error === "string" ? error : "unknown");
  }
}
async function begin(name: string, expected: string | null, policy: Policy) {
  const handle = await call<string>(
    "begin",
    { name, policy },
    undefined,
    expected,
  );
  let revision = expected;
  const run = <T>(op: string, params: object = {}) =>
    call<T>(op, params, handle, revision);
  return {
    handle,
    get revision() {
      return revision;
    },
    crypto: cryptoClient((operation) => run("crypto", { operation })),
    check: () => run<void>("check"),
    policy: (policy: Policy) => run<void>("policy", { policy }),
    cache: (sealed: string | null) => run<void>("cache", { sealed }),
    loadCache: () => run<string | null>("loadCache"),
    async write(text: string) {
      revision = await run<string>("write", { text });
      return revision;
    },
    remove: () => run<void>("remove"),
    close: () => run<void>("close"),
    copy: (parts: Source[], ttl: number) =>
      run<Omit<Receipt, "deadline">>("copy", { parts, ttl }).then(timestamp),
  };
}
export type ProtectedFile = Awaited<ReturnType<typeof begin>>;
export const protectedFiles = {
  begin,
  list: () => call<string[]>("list"),
  read: (name: string) =>
    call<{ text: string | null; revision: string | null }>("read", { name }),
};
export const sensitiveClipboard = {
  copyText: isDesktop()
    ? (text: string, ttl: number) =>
        call<Omit<Receipt, "deadline">>("copyText", { text, ttl }).then(
          timestamp,
        )
    : undefined,
  clear: (operation?: string) =>
    call<ClipEvent["state"]>("clear", { operation }),
};
