import { DocumentError } from "../../../../sdk/protected-documents";

export function ensure(ok: unknown, code = "invalid"): asserts ok {
  if (!ok) throw new DocumentError(code);
}
type Reader<T> = (value: unknown) => T;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function object<T extends Record<string, unknown>>(shape: {
  [K in keyof T]: Reader<T[K]>;
}): Reader<T> {
  return (value) => {
    ensure(
      record(value) &&
        Object.keys(value).every((key) => Object.hasOwn(shape, key)),
    );
    // HMAC 输入使用 V1 声明顺序，不能依赖文件中 JSON 键的顺序。
    const result: Partial<T> = {};
    for (const key in shape) result[key] = shape[key](value[key]);
    function complete(data: Partial<T>): data is T {
      return Object.keys(shape).every((key) => Object.hasOwn(data, key));
    }
    ensure(complete(result));
    return result;
  };
}
function list<T>(read: Reader<T>): Reader<T[]> {
  return (value) => {
    ensure(Array.isArray(value));
    return value.map(read);
  };
}
function text(value: unknown) {
  ensure(typeof value === "string" && !/[\ud800-\udfff]/u.test(value));
  return value;
}
function flag(value: unknown) {
  ensure(typeof value === "boolean");
  return value;
}
export const nil = "00000000-0000-0000-0000-000000000000";
export function uuid(value: unknown) {
  const id = text(value);
  ensure(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id));
  return id.toLowerCase();
}
const rowId = (value: unknown) => (value === undefined ? nil : uuid(value));
const nullableText = (v: unknown) =>
  v === null || v === undefined ? null : text(v);
const options = object({
  role: text,
  kind: text,
  reauth: flag,
  searchable: flag,
  defaultLogin: flag,
  defaultPassword: flag,
});
export type Options = ReturnType<typeof options>;
export const defaults: Options = {
  role: "custom",
  kind: "单行",
  reauth: false,
  searchable: true,
  defaultLogin: false,
  defaultPassword: false,
};
function fieldOptions(value: unknown) {
  if (value === undefined) return undefined;
  ensure(record(value));
  const result: Record<number, Options> = {};
  for (const [key, v] of Object.entries(value)) {
    ensure(/^(0|[1-9]\d*)$/.test(key) && Number(key) < 256);
    result[Number(key)] = options(v);
  }
  return Object.keys(result).length ? result : undefined;
}
const field = object({
  name: text,
  value: text,
  encrypted: flag,
  hidden: flag,
});
const account = object({
  id: rowId,
  status: text,
  created: text,
  updated: text,
  fields: list(field),
  fieldOptions,
});
const entry = object({
  id: rowId,
  type: text,
  name: text,
  description: text,
  created: text,
  updated: text,
  accounts: list(account),
});
const file = object({
  version: (v: unknown) => {
    ensure(v === 1);
    return 1 as const;
  },
  id: uuid,
  name: text,
  icon: text,
  color: text,
  created: text,
  updated: text,
  description: nullableText,
  hint: text,
  salt: text,
  verification: text,
  payload: object({ entries: list(entry) }),
  integrity: text,
});
export type FileV1 = ReturnType<typeof file>;
export type StoredAccount = ReturnType<typeof account>;
export const descriptor = object({
  id: uuid,
  label: text,
  role: text,
  kind: text,
  value: (v: unknown) => {
    ensure(v == null);
    return null;
  },
  plaintext: (v: unknown) => {
    ensure(v === undefined || v === false);
    return false;
  },
  reference: (v: unknown) => (v == null ? null : uuid(v)),
  hidden: flag,
  reauth: flag,
  searchable: flag,
  defaultLogin: flag,
  defaultPassword: flag,
  choices: (v: unknown) => (v === undefined ? [] : list(text)(v)),
});
export function parse(value: unknown) {
  const data = file(value);
  const size = (v: string) => new TextEncoder().encode(v).length;
  ensure(
    data.id !== nil &&
      data.name.trim() &&
      size(data.name) <= 512 &&
      size(data.icon) <= 64 &&
      size(data.color) <= 32,
  );
  ensure(/^[A-Za-z0-9+/]{43}=$/.test(data.salt));
  return data;
}
