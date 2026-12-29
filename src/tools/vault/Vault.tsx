import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { Layers } from "lucide-react";
import {
  JuButton as Button,
  JuBadge,
  JuScrollArea,
  JuOverflowText,
  JuIconButton,
  JuActionIcon,
  JuContextMenu,
  type JuMenuAction,
} from "../../components/ju";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";
import { useOperation } from "../../sdk/operation";
import { useWindowPhase } from "../../sdk/windows/lifecycle";
import { isDesktop, onAppEvent } from "../../sdk/windows/host";
import {
  documents as api,
  onProtectedEvent,
  DocumentError,
  type Content,
  type Opened,
  type Entry,
  type Field,
  type Row,
  type Service,
  type Receipt,
  type ClipEvent,
  type Selection,
} from "../../sdk/protected-documents";
import {
  BookDialog,
  CopyDialog,
  Modal,
  Password,
  type Command,
} from "./Dialogs";
import { defaults, policyOf, message } from "./model";
import { readPreferences } from "./preferences";
import { Editor, type Edit } from "./Editor";
import { newService, newAccount, rowName, validate } from "./model";
import { useVaultKeyboard } from "./keyboard";
import { Books } from "./Books";
import { useRowDrag } from "./useRowDrag";
import { ServiceList } from "./ServiceList";
import { selectionClipboard } from "./selection";
import s from "./vault.module.css";

const cleanupWarning = "剪贴板可能仍含敏感内容，请手动清除";
const windowsDefaultDoubleClickMs = 500;
const goldenAngle = 180 * (3 - Math.sqrt(5));
type Dialog = Command | "delete" | "deleteConfirm" | "draft" | "unsaved";
type Clip = Receipt & { field?: string };

function RowTools({
  row,
  edit,
  copy,
  remove,
}: {
  row: Row;
  edit: () => void;
  copy: () => void;
  remove: () => void;
}) {
  const label = row.kind === "account" ? "账号" : "条目";
  const actions: JuMenuAction[] = [
    {
      label: "编辑",
      icon: <JuActionIcon name="edit" />,
      onClick: edit,
    },
    {
      label: "复制",
      icon: <JuActionIcon name="copy" />,
      onClick: copy,
    },
    {
      label: "删除",
      danger: true,
      separator: true,
      onClick: remove,
    },
  ];
  return (
    <div className={s.tools} data-row-tools>
      <JuContextMenu trigger="click" actions={actions}>
        <JuIconButton
          size="compact"
          label={`${label}更多操作`}
          title="更多操作"
        >
          <JuActionIcon name="more" />
        </JuIconButton>
      </JuContextMenu>
    </div>
  );
}
function FieldValue({
  field,
  copied,
  shown,
  display,
  copy,
  copyFull,
}: {
  field: Field;
  copied: boolean;
  shown?: string;
  display: () => void;
  copy: () => Promise<void>;
  copyFull: () => Promise<void>;
}) {
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function cancel() {
    clearTimeout(pending.current);
  }
  useEffect(() => cancel, []);
  const hint = field.hidden ? "单击显示或隐藏，双击复制明文" : "双击复制明文";
  return (
    <div
      className={s.value}
      role="button"
      tabIndex={-1}
      aria-label={`${field.label}，${copied ? "已复制" : hint}`}
      title={hint}
      onBlur={cancel}
      onClickCapture={(e) => {
        if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target))
          return;
        if (field.hidden) {
          e.stopPropagation();
          e.currentTarget.focus({ preventScroll: true });
          cancel();
          if (e.detail === 1) {
            const target = e.currentTarget;
            pending.current = setTimeout(() => {
              if (document.hasFocus() && document.activeElement === target)
                display();
            }, windowsDefaultDoubleClickMs);
          }
        }
      }}
      onDoubleClickCapture={(e) => {
        if (
          e.button !== 0 ||
          !(e.target instanceof Node) ||
          !e.currentTarget.contains(e.target)
        )
          return;
        cancel();
        e.stopPropagation();
        void copy();
      }}
    >
      <JuOverflowText
        key={shown === undefined ? "normal" : "revealed"}
        tabIndex={-1}
        text={shown ?? field.display ?? ""}
        copyText={copyFull}
      />
      {copied ? (
        <JuActionIcon name="success" color="var(--success)" />
      ) : (
        field.hidden && (
          <JuActionIcon
            name={shown === undefined ? "showPassword" : "hidePassword"}
          />
        )
      )}
    </div>
  );
}
function FieldList({
  row,
  copiedField,
  visible,
  display,
  copy,
  copyText,
  copyFull,
}: {
  row: Row;
  copiedField?: string;
  visible?: { id: string; value: string };
  display: (f: Field) => void;
  copy: (f: Field) => Promise<void>;
  copyFull: (f: Field) => Promise<void>;
  copyText: (text: string) => Promise<void>;
}) {
  const fields = row.fields.filter((f) => f.display);
  if (!fields.length) return null;
  return (
    <div className={s.values}>
      {fields.map((f) => {
        const shown = visible?.id === f.id;
        return (
          <div
            className={s.cell}
            key={f.id}
            data-wide={["备注", "remark"].includes(f.label)}
          >
            <small>
              <JuOverflowText
                text={f.label + (f.risk ? " · 需验证" : "")}
                tabIndex={-1}
                copyText={copyText}
              />
            </small>
            <FieldValue
              field={f}
              copied={copiedField === f.id}
              shown={shown ? visible.value : undefined}
              display={() => display(f)}
              copy={() => copy(f)}
              copyFull={() => copyFull(f)}
            />
          </div>
        );
      })}
    </div>
  );
}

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
  const [clip, setClip] = useState<Clip>();
  const [now, tick] = useState(Date.now);
  const [scope, setScope] = useState<Selection>();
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
  const hues = useMemo(
    () =>
      new Map(
        [...related]
          .sort(
            (a, b) =>
              a.created.localeCompare(b.created) || a.id.localeCompare(b.id),
          )
          .map((row, i) => [row.id, (218 + i * goldenAngle) % 360]),
      ),
    [related],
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
    setScope(undefined);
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
    if (value.hintDamaged) notify("辅助提示损坏，未影响打开。");
  }
  async function closeBook() {
    if (doc) await api.close(doc);
    reset();
  }
  useOperation({
    active: !!doc && !edit && !dialog && !scope && !reveal,
    cancel: () => run(closeBook),
  });
  function choose(id: string) {
    focus.current++;
    show(undefined);
    select(id);
  }
  const recordCopy = useCallback((receipt: Receipt, field?: string) => {
    tick(receipt.deadline - receipt.remainingMs);
    setClip({ ...receipt, field });
    notify("");
  }, []);
  useEffect(() => {
    if (!clip?.field) return;
    const timer = setTimeout(() => {
      setClip((current) =>
        current === clip ? { ...clip, field: undefined } : current,
      );
    }, 1500);
    return () => clearTimeout(timer);
  }, [clip]);
  useEffect(
    () => selectionClipboard(settings.ttl, recordCopy, refreshError),
    [settings.ttl, recordCopy, refreshError],
  );
  async function copy(selection: Selection) {
    if (!doc) return;
    const start = generation.current;
    const plan = await api.prepare(doc, selection);
    if (start !== generation.current) return;
    if (plan.summary.confirm || plan.summary.reauth) {
      setScope(selection);
      return;
    }
    const receipt = await api.publish(doc, plan.plan, false, settings.ttl);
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
    const timer =
      phase === "active" && clip
        ? setInterval(() => tick(Date.now()), 500)
        : undefined;
    return () => clearInterval(timer);
  }, [phase, clip]);
  useEffect(() => {
    const stop = onProtectedEvent<ClipEvent>(
      "sensitive-clipboard:changed",
      (event) => {
        if (event.state === "cleanupFailed") notify(cleanupWarning);
        setClip((old) =>
          old?.operation === event.operation ? undefined : old,
        );
      },
    );
    function blur() {
      focus.current++;
      show(undefined);
      password("");
    }
    window.addEventListener("blur", blur);
    return () => {
      stop();
      window.removeEventListener("blur", blur);
    };
  }, []);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => show(undefined), 10000);
    return () => clearTimeout(timer);
  }, [visible]);
  useEffect(() => {
    if (!doc) return;
    const stop = onProtectedEvent<{ documentHandle: string; reason: string }>(
      "protected:closed",
      (event) => {
        if (
          event.reason !== "manual" &&
          event.documentHandle === doc.documentHandle
        ) {
          reset();
          resolveClose(true);
        }
      },
    );
    return stop;
  }, [doc, reset]);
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
      if (clip) await api.clear(clip.operation);
      reset();
      return true;
    }),
  );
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
  const accountDrag = useRowDrag(related, busy, swap);
  function toolsFor(row: Row) {
    if (!doc) return null;
    return (
      <RowTools
        row={row}
        edit={() => setEdit({ data: doc.data, id: row.id })}
        copy={() => void run(() => copy({ root: row.id }))}
        remove={() => {
          choose(row.id);
          setDialog("delete");
        }}
      />
    );
  }
  async function copyText(text: string) {
    if (!api.copyText) throw Error("剪贴板不可用");
    recordCopy(await api.copyText(text, settings.ttl));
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
      label: "复制整本明文",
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
        <section className={s.home}>
          <Books
            entries={entries}
            sorting={sorting}
            open={requestOpen}
            create={() => setDialog("create")}
            reorder={reorder}
          />
        </section>
      ) : (
        <div className={s.workspace}>
          <aside className={s.rail}>
            <div className={s.railHead}>
              <h2>
                条目 <JuBadge>{services.length}</JuBadge>
              </h2>
              <Button size="compact" onClick={() => add()}>
                <JuActionIcon name="add" />
                新增条目
              </Button>
            </div>
            <ServiceList
              services={services}
              selected={service}
              busy={busy}
              choose={choose}
              swap={swap}
              tools={toolsFor}
              copyText={copyText}
            />
            <div className={s.bookBar}>
              <JuContextMenu trigger="click" actions={bookMenu}>
                <Button variant="ghost" size="compact">
                  <JuActionIcon name="more" />
                  管理密码本
                </Button>
              </JuContextMenu>
              <Button
                variant="outline"
                size="compact"
                onClick={() => void run(closeBook)}
              >
                关闭密码本
              </Button>
            </div>
          </aside>
          <JuScrollArea
            as="section"
            label="账号列表"
            tabIndex={-1}
            className={s.detail}
            key={service?.id}
          >
            {!service ? (
              <div className={s.empty}>
                <Layers size={40} />
                <h2>添加第一个条目</h2>
              </div>
            ) : (
              <>
                <div className={s.sectionHead}>
                  <h2>
                    账号 <JuBadge>{related.length}</JuBadge>
                  </h2>
                  <Button size="compact" onClick={() => add(service)}>
                    <JuActionIcon name="add" />
                    新增账号
                  </Button>
                </div>
                {related.map((row, index) => (
                  <article
                    className={s.card}
                    key={row.id}
                    data-rows
                    aria-label={rowName(row)}
                    {...accountDrag.item(index)}
                    onFocus={() => {
                      if (current !== row) choose(row.id);
                    }}
                    onClick={() => {
                      if (current !== row) choose(row.id);
                    }}
                  >
                    <div className={s.titleRow} {...accountDrag.handle(index)}>
                      <span
                        className={s.avatar}
                        aria-hidden
                        style={{
                          backgroundColor: `hsl(${hues.get(row.id)} 65% 54%)`,
                        }}
                      />
                      <h3>
                        <JuOverflowText
                          text={rowName(row)}
                          copyText={copyText}
                          tabIndex={-1}
                        />
                      </h3>
                      {row.props.status && row.props.status !== "正常" && (
                        <JuBadge>{row.props.status}</JuBadge>
                      )}
                      {toolsFor(row)}
                    </div>
                    <FieldList
                      key={
                        scope?.field &&
                        row.fields.some((f) => f.id === scope.field)
                          ? "confirm"
                          : "view"
                      }
                      row={row}
                      {...fieldActions}
                    />
                  </article>
                ))}
              </>
            )}
          </JuScrollArea>
        </div>
      )}
      <footer className={s.footer} role="status">
        <span>
          {status ||
            (doc ? `修订 ${doc.revision} · 已保存` : `${entries.length} 本`)}
        </span>
        {clip && (
          <>
            <span>
              已复制明文，{Math.max(0, Math.ceil((clip.deadline - now) / 1000))}{" "}
              秒后清理
            </span>
            <Button
              size="compact"
              variant="ghost"
              onClick={() =>
                void run(async () => {
                  if ((await api.clear(clip.operation)) === "cleanupFailed")
                    notify(cleanupWarning);
                  setClip(undefined);
                })
              }
            >
              立即清除
            </Button>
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
            <Button
              variant="destructive"
              onClick={() => void run(() => finishClose(false))}
            >
              放弃并关闭
            </Button>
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
      ) : dialog &&
        dialog !== "draft" &&
        dialog !== "delete" &&
        dialog !== "deleteConfirm" ? (
        <BookDialog
          key={dialog}
          command={dialog}
          entry={entry}
          doc={doc}
          settings={settings}
          cancel={() => {
            setDialog(undefined);
            if (!doc && isDesktop())
              void api.resetFailures().catch(refreshError);
          }}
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
      {scope && doc && (
        <CopyDialog
          doc={doc}
          initial={scope}
          ttl={settings.ttl}
          cancel={() => {
            setScope(undefined);
            void api.cancel(doc).catch(refreshError);
          }}
          done={(receipt) => {
            setScope(undefined);
            recordCopy(receipt, scope.field);
          }}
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
