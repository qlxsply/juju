import rules from "../protected-document.json";
import type { Field } from "./types";

export function classification(field: Field) {
  const matches = (list: string[]) =>
    [field.label, field.kind, field.role].some((s) => list.includes(s));
  return {
    risk: field.reauth || matches(rules.highRisk),
    secret: matches(rules.secret),
    partial: matches(rules.partial),
  };
}

export function isSecret(label: string) {
  return (
    rules.secret.includes(label) ||
    rules.highRisk.includes(label) ||
    /密码|密钥|口令|卡号|password|token|secret|api.?key/i.test(label)
  );
}

export function isSecretField(field: Field) {
  const { risk, secret } = classification(field);
  return field.risk || risk || secret || isSecret(field.label);
}
