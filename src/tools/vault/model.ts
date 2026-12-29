import rules from "./protected-document.json";
import type {
  Content,
  Field,
  Row,
  Service,
  Account,
  Policy,
} from "../../sdk/protected-documents";

export type Preferences = Policy & { ttl: number };
export const defaults: Preferences = {
  ttl: 20,
  lockOnBlur: false,
  lockOnMinimize: false,
};
export function policyOf({ lockOnBlur, lockOnMinimize }: Preferences): Policy {
  return { lockOnBlur, lockOnMinimize };
}
export function message(e: unknown) {
  return e instanceof Error ? e.message : "操作失败。";
}
export const statuses = rules.statuses;
export const entryTypes = Object.keys(rules.accountFields);
const accountFields: Record<string, string[]> = rules.accountFields;
export const databasePorts: Record<string, string> = {
  MySQL: "3306",
  MariaDB: "3306",
  PostgreSQL: "5432",
  "SQL Server": "1433",
  Oracle: "1521",
  MongoDB: "27017",
  Redis: "6379",
};
export const cardTypes = ["储蓄卡", "公积金卡", "社保卡", "信用卡", "预付卡"];
export const options = (values: string[]) =>
  values.map((value) => ({ label: value, value }));

export function isSecret(label: string) {
  return (
    rules.secret.includes(label) ||
    rules.highRisk.includes(label) ||
    /密码|密钥|口令|卡号|password|token|secret|api.?key/i.test(label)
  );
}

export function requiresEncryption(label: string) {
  return (
    isSecret(label) ||
    rules.partial.includes(label) ||
    /手机号|邮箱|账号|昵称|username/i.test(label)
  );
}

export function makeField(label = "", entryType?: string): Field {
  const login = ["账号", "username"].includes(label);
  const password = ["密码", "password"].includes(label);
  const card = entryType === "银行卡";
  return {
    id: crypto.randomUUID(),
    label,
    role: !entryType
      ? "custom"
      : login
        ? "登录账号"
        : password
          ? "登录密码"
          : label,
    kind: entryType ? "固定" : "单行",
    hidden: password || isSecret(label),
    reauth: card && password,
    searchable: !password,
    value: "",
    reference: null,
    defaultLogin: login,
    defaultPassword: password && !card,
  };
}

function baseRow() {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), created: now, updated: now };
}
export function newService(): Service {
  return {
    ...baseRow(),
    kind: "service",
    parent: null,
    props: { type: "网站", name: "", description: "" },
    fields: [],
  };
}
export function newAccount(service: Service): Account {
  const type = service.props.type;
  return {
    ...baseRow(),
    kind: "account",
    parent: service.id,
    props: { status: "正常" },
    fields: accountFields[type].map((label) => makeField(label, type)),
  };
}
export function rowName(row: Row) {
  if (row.kind === "service") return row.props.name;
  const first = row.fields[0];
  return (first?.display ?? first?.value)?.trim() || "未填写首项";
}
export function validate(data: Content, editing?: string) {
  for (const n of data.nodes) {
    if (n.kind === "service" && !n.props.name.trim())
      throw Error("请填写条目名称。");
    if (n.kind === "account" && n.id === editing) {
      let first: Field | undefined = n.fields[0];
      const seen = new Set<string>();
      while (first?.reference && !seen.has(first.id)) {
        seen.add(first.id);
        const target: string = first.reference;
        first = n.fields.find((field) => field.id === target);
      }
      if (!(first?.value ?? first?.display)?.trim())
        throw Error("请填写第一个属性的值，作为账号标题。");
    }
    for (const f of n.fields) {
      if (!f.label.trim()) throw Error("请填写属性名称。");
      if (f.plaintext && requiresEncryption(f.label))
        throw Error("敏感属性必须加密。");
      const seen = new Set([f.id]);
      let ref = f.reference;
      while (ref) {
        const target = n.fields.find((v) => v.id === ref);
        if (!target || seen.has(ref)) throw Error("引用不存在或形成循环。");
        seen.add(ref);
        ref = target.reference;
      }
    }
  }
}
