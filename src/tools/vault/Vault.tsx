import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { JuButton, type JuMenuAction } from "../../components/ju";
import { ClassicView } from "./views/classic/ClassicView";
import { RowTools } from "./components/RowTools";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";
import { useOperation } from "../../sdk/operation";
import { useWindowPhase } from "../../sdk/windows/lifecycle";
import { isDesktop, onAppEvent } from "../../sdk/windows/host";
import { documents as api, onSessionClosed } from "./session/documents";
import {
  DocumentError,
  sensitiveClipboard,
} from "../../sdk/protected-documents";
import {
  type Content,
  type Opened,
  type Entry,
  type Field,
  type Row,
  type Service,
  type Selection,
} from "./domain/types";
import { BookDialog, type Command } from "./library/BookDialog";
import { UnlockDialog } from "./library/UnlockDialog";
import { Modal, Password } from "./components/Dialogs";
import { defaults, policyOf, message } from "./model";
import { readPreferences } from "./preferences";
import { Editor, type Edit } from "./components/Editor";
import { newService, newAccount, rowName, validate } from "./model";
import { useVaultKeyboard } from "./session/keyboard";
import { Books } from "./library/Books";
import { useClipboard, cleanupWarning } from "./session/useClipboard";
import s from "./vault.module.css";

type Dialog =
  Command | "open" | "delete" | "deleteConfirm" | "draft" | "unsaved";
export default function Vault() {
  useVaultKeyboard();
  const phase = useWindowPhase();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [entry, selectEntry] = useState<Entry>();
  const [sorting, setSorting] = useState(false);
  const [doc, setDoc] = useState<Opened>();
  const [settings, configure] = useState(defaults);
  const [dialog, setDialog] = useState<Dialog>();
  const [edit, setEdit] = useState<Edit>();
  const [selected, select] = useState("");
  const [status, notify] = useState("");
  const [reveal, requestReveal] = useState<Field>();
  const [visible, show] = useState<{ id: string; value: string }>();
  const [pw, password] = useState("");
  const [busy, working] = useState(false);
  const generation = useRef(0);
  const focus = useRef(0);
  const sequence = useRef(0);
  const queue = useRef(Promise.resolve());
  const closePending = useRef<((ok: boolean) => void) | null>(null);
  const nodes = doc?.data.nodes ?? [];
  const services = nodes.filter((n) => n.kind === "service");
  const current = nodes.find((n) => n.id === selected) ?? services[0];
  const service =
    current?.kind === "service"
      ? current
      : services.find((n) => n.id === current?.parent);
  const serviceId = service?.id;
  const related = useMemo(
    () =>
      (doc?.data.nodes ?? [])
        .filter((n) => n.kind === "account")
        .filter((n) => n.parent === serviceId),
    [doc, serviceId],
  );
  const loadingList = useRef<Promise<Entry[]> | null>(null);
  const refresh = useCallback(async () => {
    const pending = api.list();
    loadingList.current = pending;
    try {
      const list = await pending;
      if (loadingList.current === pending) setEntries(list);
    } finally {
      if (loadingList.current === pending) loadingList.current = null;
    }
  }, []);
  const refreshError = useCallback((e: unknown) => notify(message(e)), []);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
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
  const reset = useCallback(() => {
    generation.current++;
    sequence.current++;
    focus.current++;
    setDoc(undefined);
    select("");
    setDialog(undefined);
    setEdit(undefined);
    show(undefined);
    requestReveal(undefined);
    password("");
    notify("");
    void refresh().catch(refreshError);
  }, [refresh, refreshError]);
  function opened(value: Opened) {
    setDoc(value);
    setDialog(value.draftAvailable ? "draft" : undefined);
  }
  async function closeBook() {
    if (doc) await api.close(doc);
    reset();
  }
  useOperation({
    active: !!doc && !edit && !dialog && !reveal,
    cancel: () => run(closeBook),
  });
  function choose(id: string) {
    focus.current++;
    show(undefined);
    select(id);
  }
  const { clip, setClip, now, recordCopy } = useClipboard(
    phase === "active",
    settings.ttl,
    notify,
    refreshError,
  );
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
  function stage(data: Content, editing?: string) {
    if (!doc) throw Error("请重新打开密码本。");
    const seq = ++sequence.current;
    const token = generation.current;
    const work = queue.current.then(async () => {
      if (token !== generation.current || seq !== sequence.current) return;
      await api.stage(doc, data, seq, editing);
    });
    queue.current = work.catch(() => {});
    return work.then(() => seq);
  }
  async function save(data: Content, id: string) {
    if (!doc) return;
    const token = generation.current;
    validate(data, edit?.id);
    const seq = await stage(data, id || undefined);
    if (seq !== sequence.current) throw Error("编辑内容已变化，请重新保存。");
    const next = await api.save(doc, seq);
    if (token !== generation.current) return;
    setClip((old) => (old?.field ? { ...old, field: undefined } : old));
    setDoc(next);
    setEdit(undefined);
    setDialog(undefined);
    choose(id);
    notify("");
  }
  async function discard() {
    await queue.current;
    if (doc) await api.discard(doc);
    setEdit(undefined);
    setDialog(undefined);
  }
  function add(parent?: Service) {
    if (!doc) return;
    const row = parent ? newAccount(parent) : newService();
    setEdit({
      id: row.id,
      data: { ...doc.data, nodes: [...nodes, row] },
      fresh: true,
    });
  }
  function swap(row: Row, next: Row) {
    if (!doc || row === next || row.parent !== next.parent) return;
    void run(() =>
      save(
        {
          ...doc.data,
          nodes: nodes.map((n) =>
            n.id === row.id ? next : n.id === next.id ? row : n,
          ),
        },
        row.id,
      ),
    );
  }
  async function remove() {
    if (!current || !doc) return;
    const changed = nodes.filter(
      (n) =>
        n.id !== current.id &&
        !(current.kind === "service" && n.parent === current.id),
    );
    await save(
      { ...doc.data, nodes: changed },
      current.kind === "account" ? (current.parent ?? "") : "",
    );
  }
  function resolveClose(result: boolean) {
    closePending.current?.(result);
    closePending.current = null;
    setDialog(undefined);
  }
  async function finishClose(saveFirst: boolean) {
    if (edit && saveFirst) await save(edit.data, edit.id);
    else await discard();
    await closeBook();
    resolveClose(true);
  }
  useEffect(() => {
    if (phase !== "active") return;
    void refresh().catch(refreshError);
  }, [phase, refresh, refreshError]);
  useEffect(() => {
    if (phase !== "active") return;
    let live = true;
    let last = 0;
    const reload = () => {
      const id = ++last;
      void readPreferences().then(({ value }) => {
        if (live && id === last) configure(value);
      }, refreshError);
    };
    const stop = onAppEvent("vault:settings-file-changed", reload);
    void stop.then(() => {
      if (live) reload();
    }, refreshError);
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten(), refreshError);
    };
  }, [phase, refreshError]);
  useEffect(() => {
    if (!doc) return;
    let live = true;
    const session = generation.current;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const sync = async () => {
      try {
        await api.policy(doc, policyOf(settings));
      } catch (e) {
        if (!live || generation.current !== session) return;
        if (e instanceof DocumentError && e.code === "busy") {
          retry = setTimeout(sync, 500);
        } else refreshError(e);
      }
    };
    void sync();
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [doc, settings, refreshError]);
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
  useEffect(() => {
    const stop = onSessionClosed(() => {
      reset();
      resolveClose(true);
    });
    return stop;
  }, [reset]);
  useEffect(() =>
    toolCloseCoordinator.register("vault", async (reason) => {
      if (
        busy ||
        closePending.current ||
        document.querySelector('[role="dialog"] [aria-busy="true"]') ||
        (reason === "evict" && doc)
      )
        return false;
      if (edit)
        return new Promise<boolean>((resolve) => {
          closePending.current = resolve;
          setDialog("unsaved");
        });
      if (doc) await closeBook();
      else if (isDesktop()) await api.resetFailures();
      if (clip) await sensitiveClipboard.clear(clip.operation);
      reset();
      return true;
    }),
  );
  function cancelBookDialog() {
    setDialog(undefined);
    if (!doc && isDesktop()) void api.resetFailures().catch(refreshError);
  }
  function requestOpen(item: Entry) {
    void run(async () => {
      const pending = loadingList.current;
      const latest = pending
        ? (await pending).find((e) => e.id === item.id)
        : item;
      if (!latest?.header) throw Error("密码本已变更，请重新选择。");
      selectEntry(latest);
      setDialog("open");
    });
  }
  function toolsFor(row: Row) {
    if (!doc) return null;
    return (
      <RowTools
        row={row}
        edit={() => setEdit({ data: doc.data, id: row.id })}
        copy={() => void run(() => copy({ root: row.id }))}
        changeStatus={(status) => {
          if (row.kind !== "account") return;
          const updated = {
            ...row,
            props: { status },
            updated: new Date().toISOString(),
          };
          void run(() =>
            save(
              {
                ...doc.data,
                nodes: nodes.map((n) => (n.id === row.id ? updated : n)),
              },
              row.id,
            ),
          );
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
  async function reorder(next: Entry[]) {
    if (sorting) return;
    setSorting(true);
    const previous = entries.map((e) => e.id);
    setEntries(next);
    try {
      await api.reorder(
        previous,
        next.map((e) => e.id),
        policyOf(settings),
      );
      notify("");
    } catch (error) {
      setEntries(entries);
      refreshError(error);
      await refresh().catch(refreshError);
    } finally {
      setSorting(false);
    }
  }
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
            reorder={reorder}
          />
        </section>
      ) : (
        <ClassicView
          services={services}
          service={service}
          related={related}
          current={current}
          busy={busy}
          choose={choose}
          swap={swap}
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
          cancel={() => void run(discard)}
          submit={async () => {
            const draft = await api.resume(doc);
            sequence.current = draft.sequence;
            const row =
              draft.data.nodes.find((n) => n.id === draft.editing) ??
              draft.data.nodes[0];
            if (!row) throw Error("草稿中没有可编辑记录。");
            setEdit({
              data: draft.data,
              id: row.id,
              fresh: !nodes.some((n) => n.id === row.id),
            });
            setDialog(undefined);
          }}
        >
          是否恢复同一版本的编辑内容？取消会放弃草稿。
        </Modal>
      ) : dialog === "unsaved" ? (
        <Modal
          title="有未保存的修改"
          label="保存并关闭"
          cancel={() => resolveClose(false)}
          extra={
            <JuButton
              variant="destructive"
              onClick={() => void run(() => finishClose(false))}
            >
              放弃并关闭
            </JuButton>
          }
          submit={() => finishClose(true)}
        >
          是否保存当前编辑？
        </Modal>
      ) : (dialog === "delete" || dialog === "deleteConfirm") && current ? (
        <Modal
          title="删除记录"
          label={dialog === "delete" ? "继续" : "确认删除"}
          cancel={() => setDialog(undefined)}
          submit={async () =>
            dialog === "delete" ? setDialog("deleteConfirm") : remove()
          }
        >
          将删除「{doc && rowName(current)}」，无法撤销。
          {current.kind === "service" && related.length > 0
            ? `同时删除该条目的 ${related.length} 个账号。`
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
      {edit && dialog !== "unsaved" && (
        <Editor
          edit={edit}
          change={setEdit}
          save={() => save(edit.data, edit.id)}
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
