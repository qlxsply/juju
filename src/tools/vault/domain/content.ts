import { DocumentError } from "../../../sdk/protected-documents";
import type { Source } from "../../../sdk/crypto";
import rules from "../protected-document.json";
import type { Content, Field, Row, Selection } from "./types";

export interface Values {
  data: Content;
  sources: Map<string, Source>;
}
export function requireValue(ok: unknown, code = "input"): asserts ok {
  if (!ok) throw new DocumentError(code);
}
export function effective(row: Row, field: Field) {
  const seen = new Set<string>();
  let current = field,
    risk = false,
    hidden = false,
    sensitive = false,
    search = true;
  for (;;) {
    requireValue(!seen.has(current.id));
    seen.add(current.id);
    const matches = (list: string[]) =>
      [current.label, current.kind, current.role].some((s) => list.includes(s));
    risk ||= current.reauth || matches(rules.highRisk);
    hidden ||= current.hidden;
    const secret = matches(rules.secret);
    sensitive ||= risk || secret || matches(rules.partial);
    search = search && current.searchable && !hidden && !risk && !secret;
    if (!current.reference)
      return { field: current, risk, hidden, sensitive, search };
    const next = row.fields.find((f) => f.id === current.reference);
    requireValue(next);
    current = next;
  }
}
export function displayContent({ data, sources }: Values): Content {
  const view = structuredClone(data);
  for (const row of view.nodes)
    for (const f of row.fields) {
      const { field, risk, hidden } = effective(row, f);
      const source = sources.get(field.id);
      requireValue(source !== undefined);
      const display = typeof source === "string" ? source : field.display;
      requireValue(display !== undefined);
      f.risk = risk;
      f.hidden = hidden;
      if (hidden) f.value = null;
      f.display = hidden && display ? "••••••••" : display;
    }
  return view;
}
export function merge(
  data: Content,
  saved: Values,
  prior: Values = saved,
): Values {
  requireValue(data.description === saved.data.description);
  const sources = new Map<string, Source>();
  for (const row of data.nodes) {
    const old = saved.data.nodes.find((n) => n.id === row.id);
    requireValue(!old || old.kind === row.kind);
    if (row.kind === "account") {
      const status = row.props.status;
      if (old?.kind === "account") {
        const previous = old.props.status;
        requireValue(
          row.parent === old.parent &&
            (previous === status ||
              previous === "正常" ||
              (previous === "弃用" && status === "注销")),
        );
      } else requireValue(status === "正常");
    }
    for (const field of row.fields) {
      if (field.reference) {
        requireValue(field.value === null && !field.plaintext);
        continue;
      }
      if (field.value !== null) {
        sources.set(field.id, field.value);
        continue;
      }
      const from = prior.sources.has(field.id) ? prior : saved;
      const original = from.data.nodes.find((n) => n.id === row.id);
      const previous = original?.fields.find((f) => f.id === field.id);
      const value = from.sources.get(field.id);
      requireValue(
        original &&
          previous &&
          value !== undefined &&
          (!field.retain || field.retain === field.id),
      );
      const before = effective(original, previous),
        after = effective(row, field);
      const same =
        previous.kind === field.kind &&
        previous.role === field.role &&
        previous.searchable === field.searchable;
      const unhide = same && previous.hidden && !field.hidden;
      requireValue(
        !(
          (before.risk && !after.risk) ||
          (before.sensitive && !after.sensitive) ||
          (!same && !previous.plaintext && field.plaintext) ||
          (!unhide &&
            ((before.hidden && !after.hidden) ||
              (!before.search && after.search)))
        ),
        "denied",
      );
      sources.set(field.id, value);
    }
  }
  return { data, sources };
}
export function resolve(values: Values, id: string) {
  for (const row of values.data.nodes) {
    const field = row.fields.find((f) => f.id === id);
    if (field) {
      const info = effective(row, field);
      const source = values.sources.get(info.field.id);
      requireValue(source !== undefined);
      return { source, risk: info.risk };
    }
  }
  throw new DocumentError("input");
}
export function copyParts(values: Values, selection: Selection): Source[] {
  if (selection.field) return [resolve(values, selection.field).source];
  const nodes = values.data.nodes;
  const parts: Source[] = [];
  function append(row: Row) {
    if (row.kind === "project") {
      parts.push(
        `项目：${row.props.name}\n类型：${row.props.type}\n说明：${row.props.description}`,
      );
      for (const child of nodes)
        if (child.parent === row.id) {
          parts.push("\n\n");
          append(child);
        }
    } else {
      parts.push(`状态：${row.props.status}`);
      for (const f of row.fields) {
        const source = values.sources.get(effective(row, f).field.id);
        requireValue(source !== undefined);
        parts.push(`\n${f.label}：`, source);
      }
    }
  }
  for (const n of nodes) {
    if (selection.whole ? n.kind === "project" : n.id === selection.root) {
      if (parts.length) parts.push("\n\n--------------------------------\n\n");
      append(n);
    }
  }
  requireValue(parts.length);
  return parts;
}
export function search(values: Values, text: string) {
  const contains = (s: string) => s.toLowerCase().includes(text.toLowerCase());
  return values.data.nodes
    .filter((row) =>
      row.kind === "project"
        ? Object.values(row.props).some(contains)
        : row.fields.some((f) => {
            const info = effective(row, f);
            const source = values.sources.get(info.field.id);
            return (
              info.search && typeof source === "string" && contains(source)
            );
          }),
    )
    .map((n) => n.id);
}
