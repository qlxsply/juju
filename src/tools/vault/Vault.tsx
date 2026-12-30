import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { JuButton, type JuMenuAction } from "../../components/ju";
import { ClassicView } from "./views/classic/ClassicView";
import { RowTools } from "./components/RowTools";
import { useVaultSession } from "./session/useVaultSession";
import { useVaultEditor } from "./session/useVaultEditor";
import { useVaultCloseGuard } from "./session/useVaultCloseGuard";
import { useOperation } from "../../sdk/operation";
import { isDesktop } from "../../sdk/windows/host";
import { documents as api } from "./session/documents";
import {
  DocumentError,
  sensitiveClipboard,
} from "../../sdk/protected-documents";
import {
  type Opened,
  type Entry,
  type Field,
  type Row,
  type Selection,
} from "./domain/types";
import { BookDialog, type Command } from "./library/BookDialog";
import { UnlockDialog } from "./library/UnlockDialog";
import { Modal, Password } from "./components/Dialogs";
import { Editor } from "./components/Editor";
import { message, rowName } from "./model";
import { useVaultKeyboard } from "./session/keyboard";
import { Books } from "./library/Books";
import { useClipboard, cleanupWarning } from "./session/useClipboard";
import s from "./vault.module.css";

type Dialog = Command | "open" | "delete" | "deleteConfirm" | "draft";
export default function Vault() {
  useVaultKeyboard();
  const [entry, selectEntry] = useState<Entry>();
  const [dialog, setDialog] = useState<Dialog>();
  const [selected, select] = useState("");
  const [status, notify] = useState("");
  const [reveal, requestReveal] = useState<Field>();
  const [visible, show] = useState<{ id: string; value: string }>();
  const [pw, password] = useState("");
  const [busy, working] = useState(false);
  const refreshError = useCallback((e: unknown) => notify(message(e)), []);
  const {
    active,
    doc,
    setDoc,
    entries,
    sorting,
    settings,
    generation,
    resetSession,
    latestEntry,
    reorder,
  } = useVaultSession(refreshError);
  const focus = useRef(0);
  const { clip, setClip, now, recordCopy } = useClipboard(
    active,
    settings.ttl,
    notify,
    refreshError,
  );
  const {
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
  } = useVaultEditor(doc, generation, (next, id) => {
    setClip((old) => (old?.field ? { ...old, field: undefined } : old));
    setDoc(next);
    setDialog(undefined);
    choose(id);
    notify("");
  });
  const nodes = doc?.data.nodes ?? [];
  const projects = nodes.filter((n) => n.kind === "project");
  const current = nodes.find((n) => n.id === selected) ?? projects[0];
  const project =
    current?.kind === "project"
      ? current
      : projects.find((n) => n.id === current?.parent);
  const projectId = project?.id;
  const related = useMemo(
    () =>
      (doc?.data.nodes ?? [])
        .filter((n) => n.kind === "account")
        .filter((n) => n.parent === projectId),
    [doc, projectId],
  );
  const run = async (fn: () => Promise<void>) => {
    if (busy || saving) return;
    working(true);
    try {
      await fn();
    } catch (e) {
      if (e instanceof DocumentError && e.code === "stopped") reset();
      refreshError(e);
    } finally {
      working(false);
    }
  };
  function reset() {
    resetSession();
    focus.current++;
    select("");
    setDialog(undefined);
    clearEdit();
    show(undefined);
    requestReveal(undefined);
    password("");
    notify("");
  }
  function opened(value: Opened) {
    setDoc(value);
    setDialog(value.draftAvailable ? "draft" : undefined);
  }
  async function closeBook() {
    if (doc) await api.close(doc);
    reset();
  }
  const closeGuard = useVaultCloseGuard({
    busy: busy || saving || sorting,
    opened: !!doc,
    editing: !!edit,
    clipboard: clip?.operation,
    reset,
    closeBook,
    save: saveEdit,
    discard,
    report: refreshError,
  });
  useOperation({
    active: !!doc && !edit && !dialog && !reveal && !closeGuard.confirming,
    cancel: () => run(closeBook),
  });
  function choose(id: string) {
    focus.current++;
    show(undefined);
    select(id);
  }
  async function copy(selection: Selection) {
    if (!doc) return;
    const start = generation.current;
    const receipt = await api.copy(doc, selection, settings.ttl);
    if (start === generation.current) recordCopy(receipt, selection.field);
  }
  async function display(f: Field, verified?: string) {
    if (!doc) return;
    if (visible?.id === f.id) {
      show(undefined);
      return;
    }
    if (f.risk && verified === undefined) {
      requestReveal(f);
      return;
    }
    const token = focus.current;
    const value = await api.reveal(doc, f.id, verified);
    if (token === focus.current && document.hasFocus())
      show({ id: f.id, value });
    requestReveal(undefined);
    password("");
  }
  useEffect(() => {
    function blur() {
      focus.current++;
      show(undefined);
      password("");
    }
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("blur", blur);
    };
  }, []);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => show(undefined), 10000);
    return () => clearTimeout(timer);
  }, [visible]);
  function cancelBookDialog() {
    setDialog(undefined);
    if (!doc && isDesktop()) void api.resetFailures().catch(refreshError);
  }
  function requestOpen(item: Entry) {
    void run(async () => {
      selectEntry(await latestEntry(item));
      setDialog("open");
    });
  }
  function toolsFor(row: Row) {
    if (!doc) return null;
    return (
      <RowTools
        row={row}
        edit={() => changeEdit({ data: doc.data, id: row.id })}
        copy={() => void run(() => copy({ root: row.id }))}
        changeStatus={(status) => {
          if (row.kind !== "account") return;
          void run(() => changeStatus(row, status));
        }}
        remove={() => {
          choose(row.id);
          setDialog("delete");
        }}
      />
    );
  }
  async function copyText(text: string) {
    if (!sensitiveClipboard.copyText) throw Error("剪贴板不可用");
    recordCopy(await sensitiveClipboard.copyText(text, settings.ttl));
  }
  const fieldActions = {
    copiedField: clip?.field,
    copyText,
    visible,
    display: (f: Field) => void run(() => display(f)),
    copy: (f: Field) => run(() => copy({ field: f.id })),
    copyFull: (f: Field) => copy({ field: f.id }),
  };
  const bookMenu: JuMenuAction[] = [
    { label: "编辑密码本", onClick: () => setDialog("update") },
    { label: "修改主密码", onClick: () => setDialog("rekey") },
    {
      label: "复制密码本",
      separator: true,
      onClick: () => void run(() => copy({ whole: true })),
    },
    {
      label: "删除密码本",
      danger: true,
      separator: true,
      onClick: () => setDialog("remove"),
    },
  ];
  return (
    <main className={s.window}>
      {!doc ? (
        <section
          className={s.home}
          onMouseDown={(event) => {
            if (
              event.target instanceof Element &&
              !event.target.closest("button")
            )
              event.preventDefault();
          }}
        >
          <Books
            entries={entries}
            sorting={sorting}
            open={requestOpen}
            create={() => setDialog("create")}
            reorder={(next) =>
              void run(async () => {
                await reorder(next);
                notify("");
              })
            }
          />
        </section>
      ) : (
        <ClassicView
          projects={projects}
          project={project}
          related={related}
          current={current}
          busy={busy || saving}
          choose={choose}
          moveRow={(move) => void run(() => moveRow(move))}
          toolsFor={toolsFor}
          add={add}
          close={() => void run(closeBook)}
          bookMenu={bookMenu}
          fieldActions={fieldActions}
        />
      )}
      <footer className={s.footer} role="status">
        <span>{status || (doc ? "已保存" : `${entries.length} 本`)}</span>
        {clip && (
          <>
            <span>
              已复制明文，{Math.max(0, Math.ceil((clip.deadline - now) / 1000))}{" "}
              秒后清理
            </span>
            <JuButton
              size="compact"
              variant="ghost"
              onClick={() =>
                void run(async () => {
                  if (
                    (await sensitiveClipboard.clear(clip.operation)) ===
                    "cleanupFailed"
                  ) {
                    notify(cleanupWarning);
                    return;
                  }
                  setClip((old) =>
                    old?.operation === clip.operation ? undefined : old,
                  );
                })
              }
            >
              立即清除
            </JuButton>
          </>
        )}
      </footer>
      {dialog === "draft" && doc ? (
        <Modal
          title="发现加密草稿"
          label="恢复"
          cancel={() =>
            void run(async () => {
              await discard();
              setDialog(undefined);
            })
          }
          submit={async () => {
            await resume();
            setDialog(undefined);
          }}
        >
          是否恢复同一版本的编辑内容？取消会放弃草稿。
        </Modal>
      ) : closeGuard.confirming ? (
        <Modal
          title="有未保存的修改"
          label="保存并关闭"
          cancel={closeGuard.cancel}
          discard={closeGuard.discard}
          submit={closeGuard.save}
        >
          是否保存当前编辑？
        </Modal>
      ) : (dialog === "delete" || dialog === "deleteConfirm") && current ? (
        <Modal
          title="删除记录"
          label={dialog === "delete" ? "继续" : "确认删除"}
          cancel={() => setDialog(undefined)}
          submit={async () =>
            dialog === "delete" ? setDialog("deleteConfirm") : remove(current)
          }
        >
          将删除「{doc && rowName(current)}」，无法撤销。
          {current.kind === "project" && related.length > 0
            ? `同时删除该项目的 ${related.length} 个账号。`
            : ""}
        </Modal>
      ) : dialog === "open" ? (
        entry && (
          <UnlockDialog
            entry={entry}
            settings={settings}
            cancel={cancelBookDialog}
            done={opened}
          />
        )
      ) : dialog &&
        dialog !== "draft" &&
        dialog !== "delete" &&
        dialog !== "deleteConfirm" ? (
        <BookDialog
          key={dialog}
          command={dialog}
          doc={doc}
          settings={settings}
          cancel={cancelBookDialog}
          done={(next, notice) => {
            if (next) opened(next);
            else reset();
            if (notice) notify(notice);
          }}
        />
      ) : null}
      {edit && !closeGuard.confirming && (
        <Editor
          edit={edit}
          change={changeEdit}
          save={saveEdit}
          cancel={() => void run(discard)}
        />
      )}
      {reveal && (
        <Modal
          title="验证后查看"
          cancel={() => {
            password("");
            requestReveal(undefined);
          }}
          submit={() => display(reveal, pw)}
        >
          <Password value={pw} onChange={password} />
        </Modal>
      )}
    </main>
  );
}
