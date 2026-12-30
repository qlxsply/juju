import { isDesktop } from "../../../sdk/windows/host";
import {
  protectedFiles,
  DocumentError,
  type Policy,
} from "../../../sdk/protected-documents";
import type { Entry } from "../domain/types";
import { identify } from "./registry";
import { suffix } from "../protected-document.json";
import { parseJson } from "./json";

const orderFile = "order.json";
export const filename = (id: string) => id + suffix;
async function orderedIds() {
  const [names, snapshot] = await Promise.all([
    protectedFiles.list(),
    protectedFiles.read(orderFile),
  ]);
  let order: string[] = [];
  if (snapshot.text) {
    try {
      const saved = parseJson(snapshot.text);
      if (Array.isArray(saved) && saved.every((v) => typeof v === "string"))
        order = saved;
    } catch (e) {
      if (!(e instanceof DocumentError)) throw e;
    }
  }
  const rank = new Map(order.map((id, i) => [id, i]));
  const ids = names
    .filter((n) => n.endsWith(suffix))
    .map((n) => n.slice(0, -suffix.length))
    .filter((id) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id));
  ids.sort(
    (a, b) =>
      (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) ||
      a.localeCompare(b),
  );
  return { ids, revision: snapshot.revision };
}
export async function list() {
  if (!isDesktop()) return [];
  const { ids } = await orderedIds();
  const entries: Entry[] = [];
  for (const id of ids) {
    try {
      const { text, revision } = await protectedFiles.read(filename(id));
      if (!text) throw new DocumentError("invalid");
      const { metadata } = identify(text, id);
      entries.push({
        id,
        header: metadata.header,
        description: metadata.description,
        diskRevision: revision,
      });
    } catch (e) {
      if (
        !(e instanceof DocumentError) ||
        !["invalid", "io", "denied"].includes(e.code)
      )
        throw e;
      entries.push({ id, header: null, description: null, diskRevision: null });
    }
  }
  return entries;
}
export async function reorder(
  previous: string[],
  order: string[],
  policy: Policy,
) {
  const { ids, revision } = await orderedIds();
  if (JSON.stringify(previous) !== JSON.stringify(ids))
    throw new DocumentError("conflict");
  if (JSON.stringify([...order].sort()) !== JSON.stringify(ids.sort()))
    throw new DocumentError("input");
  const file = await protectedFiles.begin(orderFile, revision, policy);
  try {
    await file.write(JSON.stringify(order));
  } finally {
    await file.close();
  }
}
