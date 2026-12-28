import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { isDesktop } from "../services/tauri/environment";
import { invoke } from "../services/tauri/invoke";

export interface Header {
  name: string;
  icon: string;
  color: string;
}
export interface Entry {
  id: string;
  header: Header | null;
  revision: number | null;
  diskRevision: string | null;
}
export interface Policy {
  lockOnBlur: boolean;
  lockOnMinimize: boolean;
}
export interface Properties {
  favorite: boolean;
  pinned: boolean;
  primary: boolean;
  status: string;
  tags: string;
  passwordUpdated: string;
}
export interface Field {
  id: string;
  label: string;
  role: string;
  kind: string;
  value: string | null;
  reference: string | null;
  hidden: boolean;
  reauth: boolean;
  searchable: boolean;
  defaultLogin: boolean;
  defaultPassword: boolean;
  retain?: string;
  display?: string;
  risk?: boolean;
  choices?: string[];
}
export interface Row {
  id: string;
  parent: string | null;
  kind: string;
  title: string;
  template: string;
  created: string;
  updated: string;
  props: Properties;
  fields: Field[];
}
export interface Content {
  created: string;
  updated: string;
  description: string;
  nodes: Row[];
}
export interface Opened {
  documentHandle: string;
  id: string;
  header: Header;
  revision: number;
  diskRevision: string;
  draftAvailable: boolean;
  hintDamaged: boolean;
  data: Content;
}
export interface Selection {
  root?: string;
  field?: string;
  includeNodes?: string[];
  includeFields?: string[];
  excludeHighRisk: boolean;
}
export interface Plan {
  plan: string;
  summary: {
    services: number;
    accounts: number;
    fields: number;
    highRisk: number;
    warnings: Record<string, number>;
    confirm: boolean;
    reauth: boolean;
  };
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
export interface Transfer {
  plan: string;
  name: string;
  source: string;
  revision: number;
  exists: boolean;
}
export type ClipEvent = { operation: string; state: string };
const messages: Record<string, string> = {
  input: "请检查填写内容、字段引用和默认项。",
  denied: "此操作需要重新验证，或会降低字段保护。",
  password: "主密码错误或验证信息已损坏。",
  invalid: "文件格式不支持或内容已损坏，已停止操作。",
  conflict: "文件或草稿版本已变化，请重新打开核对。",
  stopped: "文档已关闭，请重新打开。",
  busy: "操作正在进行或剪贴板被占用，请稍后重试。",
  random: "安全随机源不可用。",
  protection: "剪贴板保护不可用，未发布明文。",
  io: "文件操作失败，请检查空间和目录权限。",
  unknown: "提交结果不明，请重新打开文件核实，勿重复写入。",
  cancelled: "已取消。",
};
export class DocumentError extends Error {
  constructor(readonly code: string) {
    super(messages[code] ?? "操作失败，请检查文档状态。");
  }
}
const instance = new URLSearchParams(location.search).get("instance");
const call = async <T>(
  op: string,
  params: object = {},
  doc?: Opened,
): Promise<T> => {
  if (!isDesktop()) throw new Error("请在 JuJu 桌面端操作加密文件。");
  try {
    return await invoke<T>("protected_document", {
      instance,
      documentHandle: doc?.documentHandle,
      diskRevision: doc?.diskRevision,
      request: { op, ...params },
    });
  } catch (error) {
    throw new DocumentError(typeof error === "string" ? error : "unknown");
  }
};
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
function changes(data: Content) {
  return {
    ...data,
    nodes: data.nodes.map((row) => ({
      ...row,
      fields: row.fields.map((field) => {
        const input = { ...field };
        delete input.display;
        delete input.risk;
        if (input.value === null && !input.reference) input.retain ??= field.id;
        else delete input.retain;
        return input;
      }),
    })),
  };
}
export const documents = {
  list: () => (isDesktop() ? call<Entry[]>("list") : Promise.resolve([])),
  open: (entry: Entry, password: string, policy: Policy) =>
    call<Opened | { failed: true; hint: string | null }>("open", {
      id: entry.id,
      diskRevision: entry.diskRevision,
      password,
      policy,
    }),
  create: (
    header: Header,
    password: string,
    repeat: string,
    hint: string,
    description: string,
    policy: Policy,
  ) =>
    call<Opened>("create", {
      header,
      password,
      repeat,
      hint,
      description,
      policy,
    }),
  resetFailures: () => call<void>("resetFailures"),
  close: (doc: Opened) => call<void>("close", {}, doc),
  duplicate: (
    doc: Opened,
    name: string,
    current: string,
    password: string,
    repeat: string,
  ) => call<void>("duplicate", { name, current, password, repeat }, doc),
  policy: (doc: Opened, policy: Policy) =>
    call<void>("policy", { policy }, doc),
  search: (doc: Opened, text: string) =>
    call<string[]>("search", { text }, doc),
  reveal: (doc: Opened, field: string, password?: string) =>
    call<string>("reveal", { field, password }, doc),
  stage: (doc: Opened, data: Content, sequence: number, editing?: string) =>
    call<void>("stage", { data: changes(data), sequence, editing }, doc),
  save: (doc: Opened, sequence: number) =>
    call<Opened>("save", { sequence }, doc),
  resume: (doc: Opened) =>
    call<{ data: Content; sequence: number; editing: string | null }>(
      "resumeDraft",
      {},
      doc,
    ),
  discard: (doc: Opened) => call<void>("discardDraft", {}, doc),
  update: (doc: Opened, header: Header, description: string) =>
    call<Opened>("updateHeader", { header, description }, doc),
  hint: (doc: Opened, password: string, hint: string) =>
    call<Opened>("changeHint", { password, hint }, doc),
  rekey: (
    doc: Opened,
    current: string,
    password: string,
    repeat: string,
    hint?: string,
  ) => call<void>("rekey", { current, password, repeat, hint }, doc),
  remove: (doc: Opened, password: string) =>
    call<void>("remove", { password, confirmed: true }, doc),
  verify: (doc: Opened) => call<void>("verify", {}, doc),
  backup: (doc: Opened) => call<void>("backup", {}, doc),
  chooseSource: () =>
    call<{ ticket: string; name: string; revision: number }>("chooseSource"),
  inspect: (source: string, password: string) =>
    call<Transfer>("inspect", { source, password }),
  restore: (plan: string, current: string, separate: boolean) =>
    call<void>("restore", { plan, current, separate }),
  prepare: (doc: Opened, selection: Selection) =>
    call<Plan>("prepare", { selection }, doc),
  cancel: (doc: Opened) => call<void>("cancel", {}, doc),
  publish: (
    doc: Opened,
    plan: string,
    confirmed: boolean,
    ttl: number,
    password?: string,
  ) =>
    call<Omit<Receipt, "deadline">>(
      "publish",
      { plan, confirmed, password, ttl },
      doc,
    ).then(timestamp),
  clear: (operation: string) => call<string>("clear", { operation }),
};
