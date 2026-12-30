import type { Sealed, SealInput, Source } from "../../../../sdk/crypto";
import type { ProtectedFile } from "../../../../sdk/protected-documents";
import { effective, type Values } from "../../domain/content";
import type { Account, Field, Header, Row } from "../../domain/types";
import type { Decoded } from "../types";
import { parseJson } from "../json";
import {
  algorithm,
  associated,
  authenticated,
  binaryId,
  bytes,
  fieldId,
  pack,
  unpack,
  verification,
  verify,
  type Keys,
} from "./crypto";
import {
  defaults,
  descriptor,
  ensure,
  nil,
  type FileV1,
  type StoredAccount,
} from "./schema";

// 只用于 V1 解码与写入，不能跟随新建模板的增删而改变。
const types = new Set([
  "网站",
  "软件",
  "APP",
  "服务器",
  "数据库",
  "银行卡",
  "自定义",
]);
const passwordRoles = new Set([
  "密码",
  "登录密码",
  "卡号",
  "令牌",
  "Token",
  "授权码",
  "密钥文本",
  "口令",
  "网银密码",
  "手机银行密码",
  "查询密码",
  "无线密码",
  "宽带密码",
  "许可证",
  "激活码",
]);
function status(value: string): Account["props"]["status"] {
  ensure(value === "正常" || value === "弃用" || value === "注销");
  return value;
}
function time(value = new Date().toISOString()) {
  if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return value;
  const date = new Date(value);
  ensure(Number.isFinite(date.getTime()));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
export function headerOf({ name, icon, color }: Header) {
  return { name, icon, color };
}
export async function reveal(host: ProtectedFile, source: Source) {
  if (typeof source === "string") return source;
  const [raw] = await host.crypto.open(algorithm, [source]);
  const value = parseJson(raw);
  ensure(typeof value === "string");
  return value;
}
export async function decode(
  host: ProtectedFile,
  key: Keys,
  file: FileV1,
): Promise<Decoded> {
  const id = file.id;
  await verify(host, file, key);
  const names: Sealed[] = [],
    values: Sealed[] = [];
  for (const entry of file.payload.entries) {
    ensure(types.has(entry.type) && entry.name.trim());
    for (const account of entry.accounts) {
      ensure(account.fields.length > 0 && account.fields.length <= 256);
      for (const k of Object.keys(account.fieldOptions ?? {}))
        ensure(account.fields[Number(k)]?.encrypted === false);
      account.fields.forEach((f, i) => {
        if (!f.encrypted) return;
        const aad = (part: "name" | "value") =>
          associated(id, entry.id, account.id, i, part);
        names.push({ aad: aad("name"), key: key.data, cipher: unpack(f.name) });
        values.push({
          aad: aad("value"),
          key: key.data,
          cipher: unpack(f.value),
        });
      });
    }
  }
  const descriptions = names.length
    ? await host.crypto.open(algorithm, names)
    : [];
  const states = values.length
    ? await host.crypto.inspect(algorithm, values)
    : [];
  const sources = new Map<string, Source>(),
    nonblank = new Set<string>(),
    ids = new Set<string>();
  let offset = 0,
    repaired = false;
  function unique(id: string) {
    if (id === nil) {
      repaired = true;
      id = crypto.randomUUID();
    }
    ensure(!ids.has(id));
    ids.add(id);
    return id;
  }
  const nodes: Row[] = [];
  const visible: { field: Field; source: Sealed }[] = [];
  for (const e of file.payload.entries) {
    const parent = unique(e.id);
    nodes.push({
      kind: "service",
      id: parent,
      parent: null,
      created: e.created,
      updated: e.updated,
      props: { type: e.type, name: e.name, description: e.description },
      fields: [],
    });
    for (const a of e.accounts) {
      const row: Account = {
        id: unique(a.id),
        kind: "account",
        parent,
        props: { status: status(a.status) },
        created: a.created,
        updated: a.updated,
        fields: [],
      };
      const positions = await Promise.all(
        a.fields.map((field, i) =>
          field.encrypted ? undefined : fieldId(row.id, i),
        ),
      );
      for (const [i, stored] of a.fields.entries()) {
        let field: Field;
        if (stored.encrypted) {
          const index = offset++;
          field = descriptor(parseJson(descriptions[index]));
          const state = states[index];
          ensure(
            field.hidden === stored.hidden &&
              (state === null) === (field.reference !== null),
          );
          if (state !== null) {
            const source = values[index];
            sources.set(field.id, source);
            if (state === "text") nonblank.add(field.id);
            if (field.hidden)
              field.display = state === "empty" ? "" : "••••••••";
            else visible.push({ field, source });
          }
        } else {
          const fieldId = positions[i];
          ensure(fieldId);
          field = {
            ...(a.fieldOptions?.[i] ?? defaults),
            id: fieldId,
            label: stored.name,
            plaintext: true,
            hidden: stored.hidden,
            reference: null,
            value: stored.value,
            choices: [],
          };
          sources.set(field.id, stored.value);
          if (stored.value.trim()) nonblank.add(field.id);
        }
        ensure(field.id !== nil && field.label.trim());
        ensure(!field.defaultPassword || passwordRoles.has(field.role));
        unique(field.id);
        row.fields.push(field);
      }
      ensure(
        row.fields.filter((f) => f.defaultLogin).length <= 1 &&
          row.fields.filter((f) => f.defaultPassword).length <= 1,
      );
      for (const f of row.fields) effective(row, f);
      ensure(nonblank.has(effective(row, row.fields[0]).field.id));
      nodes.push(row);
    }
  }
  if (visible.length) {
    const plain = await host.crypto.open(
      algorithm,
      visible.map((v) => v.source),
    );
    visible.forEach(({ field }, i) => {
      const text = parseJson(plain[i]);
      ensure(typeof text === "string");
      field.value = text;
      sources.set(field.id, text);
    });
  }
  return {
    header: headerOf(file),
    repaired,
    data: {
      created: file.created,
      updated: file.updated,
      description: file.description ?? "",
      nodes,
    },
    sources,
  };
}
export async function encode(
  host: ProtectedFile,
  key: Keys,
  base: Pick<FileV1, "id" | "hint" | "salt">,
  header: Header,
  { data, sources }: Values,
) {
  const { id } = base;
  const [check] = await host.crypto.seal(algorithm, key.verification, [
    { aad: bytes(binaryId(id)), source: verification },
  ]);
  const file: FileV1 = {
    version: 1,
    id,
    ...headerOf(header),
    created: time(data.created),
    updated: time(),
    description: data.description || null,
    hint: base.hint,
    salt: base.salt,
    verification: pack(check),
    payload: { entries: [] },
    integrity: "",
  };
  const parents = new Map<string, StoredAccount[]>();
  const ids = new Set<string>();
  for (const n of data.nodes) {
    ensure(n.id !== nil && !ids.has(n.id), "input");
    ids.add(n.id);
    if (n.kind !== "service") continue;
    ensure(!n.fields.length && n.parent === null, "input");
    const accounts: StoredAccount[] = [];
    parents.set(n.id, accounts);
    file.payload.entries.push({
      id: n.id,
      type: n.props.type,
      name: n.props.name,
      description: n.props.description,
      created: time(n.created),
      updated: time(n.updated),
      accounts,
    });
  }
  const batch: SealInput[] = [];
  const encrypted: StoredAccount["fields"] = [];
  for (const n of data.nodes) {
    if (n.kind !== "account") continue;
    const accounts = parents.get(n.parent);
    ensure(accounts && n.fields.length <= 256, "input");
    const a: StoredAccount = {
      id: n.id,
      status: n.props.status,
      created: time(n.created),
      updated: time(n.updated),
      fields: [],
      fieldOptions: undefined,
    };
    accounts.push(a);
    const positions = new Map(
      await Promise.all(
        n.fields.map(async (f, i) => [f.id, await fieldId(n.id, i)] as const),
      ),
    );
    for (const [i, f] of n.fields.entries()) {
      ensure(!ids.has(f.id), "input");
      ids.add(f.id);
      const item = {
        name: "",
        value: "",
        encrypted: !f.plaintext,
        hidden: f.hidden,
      };
      a.fields.push(item);
      const source = sources.get(f.id);
      ensure(
        f.reference
          ? positions.has(f.reference) && source === undefined
          : source !== undefined,
        "input",
      );
      const { role, kind, reauth, searchable, defaultLogin, defaultPassword } =
        f;
      const options = {
        role,
        kind,
        reauth,
        searchable,
        defaultLogin,
        defaultPassword,
      };
      if (f.plaintext) {
        ensure(source !== undefined, "denied");
        item.name = f.label;
        item.value = await reveal(host, source);
        if (JSON.stringify(options) !== JSON.stringify(defaults))
          (a.fieldOptions ??= {})[i] = options;
      } else {
        const name = {
          id: positions.get(f.id),
          label: f.label,
          ...options,
          value: null,
          reference: f.reference ? positions.get(f.reference) : null,
          hidden: f.hidden,
          choices: f.choices ?? [],
        };
        const aad = (part: "name" | "value") =>
          associated(id, n.parent, n.id, i, part);
        batch.push(
          { aad: aad("name"), source: JSON.stringify(name) },
          {
            aad: aad("value"),
            source:
              typeof source === "object"
                ? source
                : JSON.stringify(source ?? null),
          },
        );
        encrypted.push(item);
      }
    }
  }
  if (batch.length) {
    const sealed = await host.crypto.seal(algorithm, key.data, batch);
    encrypted.forEach((f, i) => {
      f.name = pack(sealed[2 * i]);
      f.value = pack(sealed[2 * i + 1]);
    });
  }
  file.integrity = await host.crypto.sign(
    "hmac-sha256",
    key.integrity,
    authenticated(file),
  );
  return JSON.stringify(file, null, 2);
}
