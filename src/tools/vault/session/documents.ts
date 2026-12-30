import {
  DocumentError,
  onProtectedEvent,
  protectedFiles,
  sensitiveClipboard,
  type Policy,
  type ProtectedFile,
} from "../../../sdk/protected-documents";
import type {
  Content,
  Entry,
  Header,
  Opened,
  Selection,
} from "../domain/types";
import {
  copyParts,
  merge,
  displayContent,
  requireValue,
  resolve,
  search,
  type Values,
} from "../domain/content";
import { currentFormat, identify } from "../storage/registry";
import { filename, list, reorder } from "../storage/library";
import type { Codec, Decoded, VaultFormat } from "../storage/types";

interface Session {
  id: string;
  host: ProtectedFile;
  codec: Codec;
  format: VaultFormat;
  saved: Decoded;
  resumed?: Values;
  draft?: {
    sequence: number;
    editing: string | null;
    raw: string;
    values: Decoded;
  };
}
let active: Session | undefined;
let failures: { id: string; revision: string; count: number } | undefined;

function owner(doc: Opened) {
  requireValue(
    active && active.host.handle === doc.documentHandle && active.id === doc.id,
    "stopped",
  );
  return active;
}
function session(doc: Opened) {
  const s = owner(doc);
  requireValue(s.host.revision === doc.diskRevision, "conflict");
  return s;
}
function snapshot(s: Session): Opened {
  requireValue(s.host.revision, "stopped");
  return {
    id: s.id,
    header: { ...s.saved.header },
    data: displayContent(s.saved),
    formatVersion: s.format.version,
    documentHandle: s.host.handle,
    diskRevision: s.host.revision,
    draftAvailable: !!s.draft,
  };
}
async function commit(
  s: Session,
  raw: string,
  values: Decoded,
  expected: string | null,
) {
  requireValue(!values.repaired, "invalid");
  // 候选文件编码期间可能已提交过另一次修改，不能借用更新后的摘要。
  requireValue(s.host.revision === expected, "conflict");
  await s.host.write(raw);
  s.saved = values;
  s.resumed = undefined;
  s.draft = undefined;
}
async function prepare(codec: Codec, header: Header, values: Values) {
  const raw = await codec.encode(header, values);
  const decoded = await codec.decode(raw);
  requireValue(!decoded.repaired, "invalid");
  return { raw, values: decoded };
}
async function close(s: Session) {
  await s.host.close();
  if (active === s) active = undefined;
}
async function activate(s: Session) {
  await s.host.check();
  const doc = snapshot(s);
  failures = undefined;
  active = s;
  return doc;
}
function pair(password: string, repeat: string) {
  requireValue(
    password &&
      password === repeat &&
      new TextEncoder().encode(password).length <= 4096,
  );
}
async function create(
  header: Header,
  password: string,
  repeat: string,
  hint: string,
  description: string,
  policy: Policy,
) {
  pair(password, repeat);
  const id = crypto.randomUUID();
  const host = await protectedFiles.begin(filename(id), null, policy);
  try {
    const codec = await currentFormat.create(host, id, password, hint);
    const now = new Date().toISOString();
    const next = await prepare(codec, header, {
      sources: new Map(),
      data: { nodes: [], description, created: now, updated: now },
    });
    await codec.verifyPassword(password);
    const s = { id, host, codec, format: currentFormat, saved: next.values };
    await commit(s, next.raw, next.values, null);
    return await activate(s);
  } catch (error) {
    await host.close();
    throw error;
  }
}
async function open(entry: Entry, password: string, policy: Policy) {
  const { id, diskRevision } = entry;
  const { text, revision } = await protectedFiles.read(filename(id));
  requireValue(text && revision && revision === diskRevision, "conflict");
  const { format, input, metadata } = identify(text, id);
  const host = await protectedFiles.begin(filename(id), revision, policy);
  let opened = false;
  try {
    const codec = await format.deriveForOpen(host, input, password);
    const saved = await codec.decode(text);
    const s: Session = { id, host, codec, format, saved };
    if (saved.repaired) {
      const next = await prepare(codec, saved.header, saved);
      await commit(s, next.raw, next.values, revision);
    }
    const cache = await host.loadCache();
    if (cache) {
      const draft: unknown = JSON.parse(await codec.unwrap(cache));
      requireValue(
        draft &&
          typeof draft === "object" &&
          "sequence" in draft &&
          typeof draft.sequence === "number" &&
          "editing" in draft &&
          (typeof draft.editing === "string" || draft.editing === null) &&
          "raw" in draft &&
          typeof draft.raw === "string",
        "invalid",
      );
      s.draft = {
        sequence: draft.sequence,
        editing: draft.editing,
        raw: draft.raw,
        values: await codec.decode(draft.raw),
      };
    }
    const result = await activate(s);
    opened = true;
    return result;
  } catch (e) {
    if (!(e instanceof DocumentError) || e.code !== "password") throw e;
    const count =
      failures?.id === id && failures.revision === revision
        ? failures.count + 1
        : 1;
    failures = { id, revision, count };
    return { failed: true, hint: count >= 3 ? metadata.hint : null };
  } finally {
    if (!opened) await host.close();
  }
}
export function onSessionClosed(handler: () => void) {
  return onProtectedEvent<{ documentHandle: string; reason: string }>(
    "protected:closed",
    ({ documentHandle, reason }) => {
      if (active?.host.handle !== documentHandle) return;
      active = undefined;
      if (reason !== "manual") handler();
    },
  );
}
export const documents = {
  list,
  reorder,
  create,
  open,
  async resetFailures() {
    failures = undefined;
  },
  close: (doc: Opened) => close(owner(doc)),
  policy: (doc: Opened, policy: Policy) => session(doc).host.policy(policy),
  async search(doc: Opened, text: string) {
    const s = session(doc);
    await s.host.check();
    return search(s.saved, text);
  },
  async reveal(doc: Opened, id: string, password?: string) {
    const s = session(doc);
    const { source, risk } = resolve(s.saved, id);
    if (risk) {
      requireValue(password, "denied");
      await s.codec.verifyPassword(password);
    }
    await s.host.check();
    return s.codec.reveal(source);
  },
  async stage(doc: Opened, data: Content, sequence: number, editing?: string) {
    const s = session(doc);
    requireValue(!s.draft || sequence > s.draft.sequence, "conflict");
    const next = await prepare(
      s.codec,
      s.saved.header,
      merge(data, s.saved, s.resumed),
    );
    const meta = { sequence, editing: editing ?? null };
    const sealed = await s.codec.wrap(
      JSON.stringify({ ...meta, raw: next.raw }),
    );
    await session(doc).host.cache(sealed);
    s.draft = { ...meta, ...next };
  },
  async save(doc: Opened, sequence: number) {
    const s = session(doc);
    requireValue(s.draft?.sequence === sequence, "conflict");
    await commit(s, s.draft.raw, s.draft.values, doc.diskRevision);
    return snapshot(s);
  },
  async resume(doc: Opened) {
    const s = session(doc);
    await s.host.check();
    requireValue(s.draft, "conflict");
    const { sequence, editing, values } = s.draft;
    s.resumed = values;
    return { data: displayContent(values), sequence, editing };
  },
  async discard(doc: Opened) {
    const s = session(doc);
    await s.host.cache(null);
    s.draft = undefined;
    s.resumed = undefined;
  },
  async update(doc: Opened, header: Header, description: string) {
    const s = session(doc);
    const next = await prepare(s.codec, header, {
      ...s.saved,
      data: { ...s.saved.data, description },
    });
    await commit(s, next.raw, next.values, doc.diskRevision);
    return snapshot(s);
  },
  async rekey(
    doc: Opened,
    current: string,
    password: string,
    repeat: string,
    hint: string,
  ) {
    pair(password, repeat);
    const s = session(doc);
    await s.codec.verifyPassword(current);
    const codec = await s.format.create(s.host, s.id, password, hint);
    try {
      const next = await prepare(codec, s.saved.header, s.saved);
      await codec.verifyPassword(password);
      await sensitiveClipboard.clear();
      await commit(s, next.raw, next.values, doc.diskRevision);
    } catch (e) {
      await codec.release();
      throw e;
    }
    await close(s);
  },
  async remove(doc: Opened, password: string) {
    const s = session(doc);
    await s.codec.verifyPassword(password);
    await session(doc).host.remove();
    active = undefined;
  },
  async copy(doc: Opened, selection: Selection, ttl: number) {
    const s = session(doc);
    return s.host.copy(copyParts(s.saved, selection), ttl);
  },
};
