import { useEffect, useRef, useState, useCallback } from "react";
import {
  BookLock,
  UserRound,
  Layers,
  Globe,
  Server,
  AppWindow,
} from "lucide-react";
import {
  JuButton as Button,
  JuIconButton,
  JuActionIcon,
  JuContextMenu,
  type JuMenuAction,
} from "../../components/ju";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";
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
import {
  newRow,
  applyTemplate,
  duplicate,
  templates,
  validate,
  identities,
} from "./model";
import s from "./vault.module.css";

const cleanupWarning = "剪贴板可能仍含敏感内容，请手动清除";
const readable = (row: Row) => row.title || row.template || "无用途";
type Dialog = Command | "delete" | "deleteConfirm" | "draft" | "unsaved";
type BookAction = "update" | "duplicate" | "rekey";
const bookActions = (open: (cmd: BookAction) => void): JuMenuAction[] => [
  { label: "编辑密码本", onClick: () => open("update") },
  { label: "修改主密码", onClick: () => open("rekey") },
  { label: "复制密码本", onClick: () => open("duplicate") },
];
const pinnedFirst = (a: Row, b: Row) =>
  Number(b.props.pinned) - Number(a.props.pinned);
function EntryMark({ row }: { row: Row }) {
  const address = row.fields.some((f) => f.role === "网址" && f.display);
  const host = row.fields.some((f) => f.role === "主机" && f.display);
  const Icon = address ? Globe : host ? Server : AppWindow;
  return (
    <span
      className={s.mark}
      data-kind={address ? "web" : host ? "host" : "app"}
    >
      <Icon size={18} aria-hidden />
    </span>
  );
}
type Clip = Receipt & { deadline: number };

function RowTools({
  row,
  siblings: rows,
  edit,
  copy,
  duplicateRow,
  toggle,
  move,
  remove,
}: {
  row: Row;
  siblings: Row[];
  edit: () => void;
  copy: () => void;
  duplicateRow: () => void;
  toggle: (key: "favorite" | "pinned") => void;
  move: (direction: number) => void;
  remove: () => void;
}) {
  const label = row.kind === "account" ? "账号" : "条目";
  const siblings = rows.filter((n) => n.props.pinned === row.props.pinned);
  const actions: JuMenuAction[] = [
    {
      label: row.kind === "account" ? "复制本账号明文" : "复制条目明文",
      onClick: copy,
    },
    {
      label: `复制${label}为副本`,
      onClick: duplicateRow,
    },
    ...(["favorite", "pinned"] as const).map((key, i) => ({
      label: `${row.props[key] ? "取消" : ""}${i ? "置顶" : "收藏"}`,
      separator: i === 0,
      onClick: () => toggle(key),
    })),
    {
      label: "上移",
      disabled: siblings[0] === row,
      onClick: () => move(-1),
    },
    {
      label: "下移",
      disabled: siblings.at(-1) === row,
      onClick: () => move(1),
    },
    {
      label: `删除${label}`,
      danger: true,
      separator: true,
      onClick: remove,
    },
  ];
  return (
    <div className={s.tools}>
      <JuIconButton
        size="compact"
        label={`编辑${label}`}
        title={`编辑${label}`}
        onClick={edit}
      >
        <JuActionIcon name="edit" />
      </JuIconButton>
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
function FieldList({
  row,
  service,
  visible,
  display,
  copy,
}: {
  row: Row;
  service: Row;
  visible?: { id: string; value: string };
  display: (f: Field) => void;
  copy: (f: Field) => void;
}) {
  const fields = row.fields.filter(
    (f) =>
      f.display && !(row.kind === "service" && f.role === "环境" && f.value),
  );
  if (!fields.length)
    return row.kind === "account" ? <p>尚未填写账号资料</p> : null;
  return (
    <div className={s.values}>
      {fields.map((f) => {
        const shown = visible?.id === f.id;
        const action = shown ? "隐藏" : "查看";
        return (
          <div
            className={s.cell}
            key={f.id}
            data-wide={["多行", "密钥文本"].includes(f.kind)}
          >
            <div className={s.text}>
              <small>
                {f.label}
                {f.risk ? " · 需验证" : ""}
                {row.kind === "account" &&
                service?.fields.some((v) => v.role === f.role && v.display)
                  ? " · 覆盖"
                  : ""}
              </small>
              <div className={s.value}>{shown ? visible.value : f.display}</div>
            </div>
            {f.value === null && (
              <JuIconButton
                size="compact"
                label={action + f.label}
                title={action + f.label}
                onClick={() => display(f)}
              >
                <JuActionIcon name={shown ? "hidePassword" : "showPassword"} />
              </JuIconButton>
            )}
            <JuIconButton
              size="compact"
              label={`复制${f.label}`}
              title={`复制${f.label}`}
              onClick={() => copy(f)}
            >
              <JuActionIcon name="copy" />
            </JuIconButton>
          </div>
        );
      })}
    </div>
  );
}

export default function Vault() {
  const phase = useWindowPhase();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [entry, selectEntry] = useState<Entry>();
  const [afterOpen, setAfterOpen] = useState<BookAction>();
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
  const [draftState, staged] = useState("");
  const generation = useRef(0);
  const focus = useRef(0);
  const sequence = useRef(0);
  const queue = useRef(Promise.resolve());
  const closePending = useRef<((ok: boolean) => void) | null>(null);
  const nodes = doc?.data.nodes ?? [];
  const services = nodes.filter((n) => n.kind === "service").sort(pinnedFirst);
  const accounts = nodes.filter((n) => n.kind === "account");
  const current = nodes.find((n) => n.id === selected) ?? services[0];
  const service =
    current?.kind === "service"
      ? current
      : services.find((n) => n.id === current?.parent);
  const related = accounts
    .filter((n) => n.parent === service?.id)
    .sort(pinnedFirst);
  const refresh = useCallback(
    () =>
      api.list().then((list) => {
        setEntries(list);
      }),
    [],
  );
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
    setAfterOpen(undefined);
    select("");
    setScope(undefined);
    setDialog(undefined);
    setEdit(undefined);
    show(undefined);
    requestReveal(undefined);
    password("");
    staged("");
    notify("");
    void refresh().catch(refreshError);
  }, [refresh, refreshError]);
  function opened(value: Opened) {
    setDoc(value);
    setDialog(
      value.draftAvailable
        ? "draft"
        : dialog === "open"
          ? afterOpen
          : undefined,
    );
    setAfterOpen(undefined);
    if (value.hintDamaged) notify("辅助提示损坏，未影响打开。");
  }
  async function closeBook() {
    if (doc) await api.close(doc);
    reset();
  }
  function choose(id: string) {
    focus.current++;
    show(undefined);
    select(id);
  }
  function recordCopy(receipt: Receipt) {
    tick(receipt.deadline - receipt.remainingMs);
    setClip({ ...receipt, deadline: receipt.deadline });
    notify("");
  }
  async function copyField(f: Field) {
    if (!doc || !f.display) return;
    const selection = { field: f.id, excludeHighRisk: false };
    const start = generation.current;
    const plan = await api.prepare(doc, selection);
    if (start !== generation.current) return;
    if (plan.summary.confirm || plan.summary.reauth) {
      setScope(selection);
      return;
    }
    recordCopy(await api.publish(doc, plan.plan, false, settings.ttl));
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
  function change(next: Edit) {
    setEdit(next);
    staged("正在暂存");
    void stage(next.data, next.id).then(
      (seq) => {
        if (seq === sequence.current) staged("草稿已加密暂存");
      },
      () => staged("草稿尚未暂存"),
    );
  }
  async function save(data: Content, id: string) {
    if (!doc) return;
    const token = generation.current;
    validate(data);
    const seq = await stage(data, id || undefined);
    if (seq !== sequence.current) throw Error("编辑内容已变化，请重新保存。");
    const next = await api.save(doc, seq);
    if (token !== generation.current) return;
    setDoc(next);
    setEdit(undefined);
    setDialog(undefined);
    choose(id);
    staged("");
    notify("已保存");
  }
  async function discard() {
    await queue.current;
    if (doc) await api.discard(doc);
    setEdit(undefined);
    staged("");
    setDialog(undefined);
  }
  function add(kind: string, parent: string | null) {
    if (!doc) return;
    let row = newRow(kind, parent);
    if (kind === "account") row = applyTemplate(row, Object.keys(templates)[0]);
    setEdit({
      id: row.id,
      data: { ...doc.data, nodes: [...nodes, row] },
      fresh: true,
    });
  }
  function move(row: Row, direction: number) {
    if (!doc) return;
    const siblings = nodes.filter(
      (n) =>
        n.kind === row.kind &&
        (row.kind === "service" || n.parent === row.parent) &&
        n.props.pinned === row.props.pinned,
    );
    const next = siblings[siblings.indexOf(row) + direction];
    if (next)
      void run(() =>
        save(
          {
            ...doc.data,
            nodes: nodes.map((n) => (n === row ? next : n === next ? row : n)),
          },
          row.id,
        ),
      );
  }
  async function remove() {
    if (!current || !doc) return;
    const changed = nodes
      .filter(
        (n) =>
          n !== current &&
          !(current.kind === "service" && n.parent === current.id),
      )
      .map((n) => (n.parent === current.id ? { ...n, parent: null } : n));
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
    let retry: ReturnType<typeof setTimeout> | undefined;
    const sync = async () => {
      try {
        await api.policy(doc, policyOf(settings));
      } catch (e) {
        if (!live) return;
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
    const prevent = (e: Event) => e.preventDefault();
    const block = ["copy", "cut", "dragstart", "contextmenu"];
    block.forEach((name) => document.addEventListener(name, prevent, true));
    function blur() {
      focus.current++;
      show(undefined);
      password("");
    }
    window.addEventListener("blur", blur);
    return () => {
      stop();
      window.removeEventListener("blur", blur);
      block.forEach((name) =>
        document.removeEventListener(name, prevent, true),
      );
    };
  }, []);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => show(undefined), 10000);
    return () => clearTimeout(timer);
  }, [visible]);
  useEffect(() => {
    if (!doc) return;
    const stop = onProtectedEvent<{ documentHandle: string }>(
      "protected:closed",
      (event) => {
        if (event.documentHandle === doc.documentHandle) {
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
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === "l" && doc) {
        e.preventDefault();
        if (dialog || scope || reveal || busy || e.repeat) return;
        if (edit) setDialog("unsaved");
        else void run(closeBook);
        return;
      }
      if (dialog || scope || reveal || busy) return;
      if (edit) {
        if (e.ctrlKey && k === "s") {
          e.preventDefault();
          void run(() => save(edit.data, edit.id));
        }
        return;
      }
      if (
        e.key === "Delete" &&
        current &&
        e.target instanceof HTMLElement &&
        e.target.closest("[data-rows]")
      ) {
        e.preventDefault();
        setDialog("delete");
        return;
      }
      if (
        !e.ctrlKey ||
        (e.target instanceof HTMLElement &&
          e.target.closest("input,textarea,[contenteditable=true]"))
      )
        return;
      if (k === "n") {
        if (doc) add("service", null);
        else setDialog("create");
      } else if (!doc) return;
      else if (k === "e" && current)
        setEdit({ id: current.id, data: doc.data });
      else if (
        (k === "u" || (k === "c" && e.shiftKey)) &&
        current?.kind === "account"
      ) {
        const choices = current.fields.filter(
          (f) =>
            f.display &&
            (k === "u" ? identities.includes(f.role) : f.role === "登录密码"),
        );
        const target =
          choices.find((f) =>
            k === "u" ? f.defaultLogin : f.defaultPassword,
          ) ?? (choices.length === 1 ? choices[0] : undefined);
        if (target) void run(() => copyField(target));
        else notify("请在详情选择要复制的字段或设置默认项。");
      } else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function requestOpen(item: Entry, action?: BookAction) {
    selectEntry(item);
    setAfterOpen(action);
    setDialog("open");
  }
  function toolsFor(row: Row) {
    if (!doc) return null;
    return (
      <RowTools
        row={row}
        siblings={row.kind === "account" ? related : services}
        edit={() => setEdit({ data: doc.data, id: row.id })}
        copy={() => setScope({ root: row.id, excludeHighRisk: false })}
        duplicateRow={() => {
          const d = duplicate(doc.data, row);
          setEdit({ data: d.data, id: d.row.id, fresh: true });
        }}
        toggle={(key) =>
          void run(() =>
            save(
              {
                ...doc.data,
                nodes: nodes.map((n) =>
                  n === row
                    ? { ...n, props: { ...n.props, [key]: !n.props[key] } }
                    : n,
                ),
              },
              row.id,
            ),
          )
        }
        move={(direction) => move(row, direction)}
        remove={() => {
          choose(row.id);
          setDialog("delete");
        }}
      />
    );
  }
  const fieldActions = {
    visible,
    display: (f: Field) => void run(() => display(f)),
    copy: (f: Field) => void run(() => copyField(f)),
  };
  const bookMenu: JuMenuAction[] = [
    ...bookActions(setDialog),
    { label: "修改提示", onClick: () => setDialog("hint") },
    {
      label: "复制整本明文",
      separator: true,
      onClick: () => setScope({ excludeHighRisk: false }),
    },
    { label: "检查完整性", onClick: () => setDialog("verify") },
    { label: "备份加密文件", onClick: () => setDialog("backup") },
    {
      label: "删除密码本",
      danger: true,
      separator: true,
      onClick: () => setDialog("remove"),
    },
  ];
  const environment = service?.fields.find((f) => f.role === "环境" && f.value);
  return (
    <main className={s.window}>
      {!doc ? (
        <section className={s.home}>
          <header className={s.header}>
            <div>
              <h1>我的密码本</h1>
              <p>本地加密存储 · 打开时验证各自的主密码</p>
            </div>
          </header>
          <div className={s.actions}>
            <Button onClick={() => setDialog("create")}>
              <JuActionIcon name="add" />
              新建密码本
            </Button>
            <Button variant="outline" onClick={() => setDialog("inspect")}>
              打开文件 / 恢复备份
            </Button>
          </div>
          <div className={s.books}>
            {!entries.length && (
              <div className={s.empty}>
                <BookLock size={44} />
                <h2>还没有密码本</h2>
                <p>
                  {isDesktop()
                    ? "为个人、家庭或工作分别创建密码本。"
                    : "请在 Windows 桌面端创建和打开密码本。"}
                </p>
              </div>
            )}
            {entries.map((item) => (
              <div key={item.id} className={s.bookRow}>
                <button
                  className={s.book}
                  disabled={!item.header}
                  onClick={() => requestOpen(item)}
                >
                  <span
                    className={s.icon}
                    style={{ backgroundColor: item.header?.color }}
                  >
                    {item.header?.icon}
                  </span>
                  <div>
                    <strong>
                      {item.header?.name ?? "文件损坏或版本不支持"}
                    </strong>
                    <p>
                      {item.header
                        ? `修订 ${item.revision}`
                        : "保留原件，请从备份恢复"}
                    </p>
                  </div>
                  {item.header && <span>打开</span>}
                </button>
                {item.header && (
                  <JuContextMenu
                    trigger="click"
                    actions={bookActions((cmd) => requestOpen(item, cmd))}
                  >
                    <JuIconButton
                      label={`管理${item.header.name}`}
                      title="管理密码本"
                    >
                      <JuActionIcon name="more" />
                    </JuIconButton>
                  </JuContextMenu>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : (
        <div className={s.workspace}>
          <aside className={s.rail}>
            <div className={s.railHead}>
              <h2>
                条目 <small>{services.length}</small>
              </h2>
              <Button size="compact" onClick={() => add("service", null)}>
                <JuActionIcon name="add" />
                新增条目
              </Button>
            </div>
            <nav
              className={s.list}
              data-rows
              aria-label="条目列表"
              onKeyDown={(e) => {
                if (
                  e.defaultPrevented ||
                  e.nativeEvent.isComposing ||
                  !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
                )
                  return;
                const buttons = Array.from(
                  e.currentTarget.querySelectorAll("button"),
                );
                const index = buttons.findIndex((b) => b === e.target);
                const next =
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? buttons.length - 1
                      : index + (e.key === "ArrowDown" ? 1 : -1);
                e.preventDefault();
                if (services[next]) {
                  choose(services[next].id);
                  buttons[next].focus();
                }
              }}
            >
              {!services.length && <p className={s.placeholder}>暂无条目</p>}
              {services.map((row) => {
                const count = accounts.filter(
                  (a) => a.parent === row.id,
                ).length;
                const detail = row.fields.find(
                  (f) => f.role === "环境" && f.display,
                )?.display;
                return (
                  <button
                    key={row.id}
                    aria-current={row === service}
                    tabIndex={row === service ? 0 : -1}
                    onClick={() => choose(row.id)}
                    onFocus={() => choose(row.id)}
                  >
                    <EntryMark row={row} />
                    <span className={s.text}>
                      <strong>{row.title}</strong>
                      <small>
                        {detail ? `${detail} · ` : ""}
                        {count} 个账号
                      </small>
                    </span>
                    {row.props.pinned && <small>置顶</small>}
                    {row.props.favorite && <JuActionIcon name="favorite" />}
                  </button>
                );
              })}
            </nav>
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
          <section className={s.detail} key={service?.id}>
            {!service ? (
              <div className={s.empty}>
                <Layers size={40} />
                <h2>添加第一个条目</h2>
                <p>一个条目可以是网站、服务器、软件或 App，支持多个账号。</p>
              </div>
            ) : (
              <>
                <div className={s.summary}>
                  <div className={s.titleRow}>
                    <h1>{service.title}</h1>
                    {environment && (
                      <button
                        className={s.badge}
                        title="复制环境"
                        aria-label="复制环境"
                        onClick={() => void run(() => copyField(environment))}
                      >
                        {environment.display}
                      </button>
                    )}
                    {toolsFor(service)}
                  </div>
                  <FieldList
                    row={service}
                    service={service}
                    {...fieldActions}
                  />
                </div>
                <div className={s.sectionHead}>
                  <h2>
                    账号 <small>{related.length}</small>
                  </h2>
                  <Button
                    size="compact"
                    onClick={() => add("account", service.id)}
                  >
                    <JuActionIcon name="add" />
                    新增账号
                  </Button>
                </div>
                {!related.length && (
                  <div className={s.noAccounts}>
                    <UserRound size={28} />
                    <p>暂无账号，点击「新增账号」添加登录信息。</p>
                  </div>
                )}
                {related.map((row, index) => (
                  <article
                    className={s.card}
                    key={row.id}
                    data-rows
                    aria-label={readable(row)}
                    onFocus={() => {
                      if (current !== row) choose(row.id);
                    }}
                    onClick={() => {
                      if (current !== row) choose(row.id);
                    }}
                  >
                    <div className={s.titleRow}>
                      <span className={s.avatar}>
                        <UserRound size={16} />
                      </span>
                      <h3>{row.title || `账号 ${index + 1}`}</h3>
                      {row.props.primary && (
                        <span className={s.badge}>默认</span>
                      )}
                      {row.props.status && row.props.status !== "正常" && (
                        <span className={s.badge}>{row.props.status}</span>
                      )}
                      {row.props.pinned && <small>置顶</small>}
                      {row.props.favorite && <JuActionIcon name="favorite" />}
                      {toolsFor(row)}
                    </div>
                    {row.props.tags && <p>{row.props.tags}</p>}
                    <FieldList row={row} service={service} {...fieldActions} />
                  </article>
                ))}
              </>
            )}
          </section>
        </div>
      )}
      <footer className={s.footer} role="status">
        <span>
          {draftState ||
            status ||
            (busy
              ? "处理中…"
              : doc
                ? `修订 ${doc.revision} · 已保存`
                : `${entries.length} 本`)}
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
          将删除「{readable(current)}」，无法撤销。
          {current.kind === "group"
            ? "组内条目将移至未分组。"
            : current.kind === "service"
              ? `关联账号：${related.map(readable).join("、") || "无"}`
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
          change={change}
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
            recordCopy(receipt);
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
