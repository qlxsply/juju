import { useRef, useState, type RefObject } from "react";
import { DocumentError } from "../../../sdk/protected-documents";
import type {
  Account,
  Edit,
  Opened,
  Project,
  Row,
  RowMove,
} from "../domain/types";
import { newAccount, newProject } from "../model";
import { documents } from "./documents";

export function useVaultEditor(
  doc: Opened | undefined,
  generation: RefObject<number>,
  committed: (next: Opened, selected: string) => void,
) {
  const [edit, setEdit] = useState<Edit>();
  const writing = useRef(false);
  const [saving, setSaving] = useState(false);

  function changeEdit(next: Edit) {
    if (!writing.current) setEdit(next);
  }
  function add(parent?: Project) {
    if (!doc) return;
    const row = parent ? newAccount(parent) : newProject();
    changeEdit({
      id: row.id,
      data: { ...doc.data, nodes: [...doc.data.nodes, row] },
      fresh: true,
    });
  }
  async function perform<T>(
    operation: (current: Opened) => Promise<T>,
    apply: (result: T) => void,
  ) {
    if (!doc) throw new DocumentError("stopped");
    if (writing.current) throw new DocumentError("busy");
    writing.current = true;
    setSaving(true);
    const token = generation.current;
    try {
      const result = await operation(doc);
      if (generation.current !== token) throw new DocumentError("stopped");
      apply(result);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  function clearEdit() {
    setEdit(undefined);
  }
  async function saveEdit() {
    if (!edit) throw new DocumentError("conflict");
    await perform(
      (current) => documents.saveEdit(current, edit),
      (next) => {
        clearEdit();
        committed(next, edit.id);
      },
    );
  }
  async function change(nodes: Row[], selected: string) {
    if (edit) throw new DocumentError("busy");
    await perform(
      (current) => documents.change(current, { ...current.data, nodes }),
      (next) => committed(next, selected),
    );
  }
  async function moveRow({ from, target, side }: RowMove) {
    if (!doc || from === target) return;
    const nodes = [...doc.data.nodes];
    const index = nodes.findIndex((row) => row.id === from);
    if (index < 0) return;
    const [row] = nodes.splice(index, 1);
    const anchor = nodes.findIndex((item) => item.id === target);
    if (anchor < 0 || nodes[anchor].parent !== row.parent) return;
    const destination = anchor + (side === "after" ? 1 : 0);
    if (destination === index) return;
    nodes.splice(destination, 0, row);
    await change(nodes, row.id);
  }
  async function remove(row: Row) {
    if (!doc) return;
    await change(
      doc.data.nodes.filter((n) => n.id !== row.id && n.parent !== row.id),
      row.parent ?? "",
    );
  }
  async function changeStatus(row: Account, status: "弃用" | "注销") {
    if (!doc) return;
    const updated = {
      ...row,
      props: { status },
      updated: new Date().toISOString(),
    };
    await change(
      doc.data.nodes.map((n) => (n.id === row.id ? updated : n)),
      row.id,
    );
  }
  function discard() {
    return perform(documents.discard, clearEdit);
  }
  function resume() {
    return perform(documents.resume, setEdit);
  }
  return {
    edit,
    changeEdit,
    clearEdit,
    saving,
    add,
    saveEdit,
    moveRow,
    remove,
    changeStatus,
    discard,
    resume,
  };
}
