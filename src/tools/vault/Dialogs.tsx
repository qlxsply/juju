import { useEffect, useState, type ReactNode } from "react";
import {
  JuButton as Button,
  JuDialog,
  JuInput,
  JuIconButton,
  JuActionIcon,
  JuSelect,
  JuCheckbox,
  JuTextarea,
} from "../../components/ju";
import {
  documents,
  type Header,
  type Transfer,
  type Opened,
  type Entry,
  type Selection,
  type Plan,
  type Receipt,
} from "../../sdk/protected-documents";
import { options, policyOf, message, type Preferences } from "./model";
import s from "./vault.module.css";

export type Command =
  | "create"
  | "duplicate"
  | "open"
  | "inspect"
  | "update"
  | "hint"
  | "rekey"
  | "remove"
  | "verify"
  | "backup"
  | "restore";
const titles = {
  create: "新建密码本",
  duplicate: "复制密码本",
  open: "打开密码本",
  inspect: "打开文件或恢复备份",
  update: "密码本信息",
  hint: "修改提示",
  rekey: "修改主密码",
  remove: "删除密码本",
  verify: "检查完整性",
  backup: "备份加密文件",
  restore: "恢复加密文件",
};
export function Modal({
  title,
  cancel,
  children,
  submit,
  label = "确认",
  wide = false,
  extra,
  disabled = false,
}: {
  title: string;
  cancel: () => void;
  children: ReactNode;
  submit: () => Promise<void>;
  label?: string;
  wide?: boolean;
  extra?: ReactNode;
  disabled?: boolean;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      await submit();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <JuDialog
      title={title}
      open
      className={wide ? s.wide : undefined}
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
      footer={
        <>
          {extra}
          <Button variant="outline" disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button
            loading={busy}
            disabled={busy || disabled}
            onClick={() => void run()}
          >
            {label}
          </Button>
        </>
      }
    >
      <div
        className={s.stack}
        onKeyDown={(e) => {
          if (
            !wide &&
            !e.defaultPrevented &&
            !e.nativeEvent.isComposing &&
            e.key === "Enter" &&
            e.target instanceof HTMLInputElement
          ) {
            e.preventDefault();
            void run();
          }
        }}
      >
        {children}
        {error && (
          <p role="alert" className={s.error}>
            {error}
          </p>
        )}
      </div>
    </JuDialog>
  );
}
export function Password({
  label = "主密码",
  value,
  onChange,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [visible, show] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const hide = () => show(false);
    const timer = setTimeout(hide, 10000);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", hide);
    };
  }, [visible]);
  return (
    <div className={s.password}>
      <JuInput
        label={label}
        type={visible ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <JuIconButton
        label={visible ? "隐藏密码" : "显示密码"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => show(!visible)}
      >
        <JuActionIcon name={visible ? "hidePassword" : "showPassword"} />
      </JuIconButton>
    </div>
  );
}
export function BookDialog({
  command,
  entry,
  doc,
  settings,
  cancel,
  done,
}: {
  command: Command;
  entry?: Entry;
  doc?: Opened;
  settings: Preferences;
  cancel: () => void;
  done: (doc?: Opened, notice?: string) => void;
}) {
  const [header, setHeader] = useState<Header>(
    doc?.header ?? {
      name: "",
      color: "#168578",
      icon: "书",
    },
  );
  const [description, describe] = useState(doc?.data.description ?? "");
  const [pw, password] = useState("");
  const [repeat, setRepeat] = useState("");
  const [old, setOld] = useState("");
  const [hint, setHint] = useState("");
  const [replaceHint, setReplaceHint] = useState(false);
  const [transfer, inspect] = useState<Transfer>();
  const [source, choose] =
    useState<Awaited<ReturnType<typeof documents.chooseSource>>>();
  const [separate, chooseSeparate] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copyName, setCopyName] = useState(`${doc?.header.name ?? ""} 副本`);
  const pair =
    command === "create" || command === "rekey" || command === "duplicate";
  const submit = async () => {
    if (pair && !pw) throw Error("请输入主密码。");
    if (pair && pw !== repeat) throw Error("两次输入的主密码不一致。");
    if (command === "create")
      return done(
        await documents.create(
          header,
          pw,
          repeat,
          hint,
          description,
          policyOf(settings),
        ),
      );
    if (command === "open" && entry) {
      const result = await documents.open(entry, pw, policyOf(settings));
      if ("failed" in result) {
        password("");
        setHint(result.hint ?? "");
        throw Error("主密码错误或验证信息已损坏。");
      }
      return done(result);
    }
    if (command === "inspect") {
      if (!source) {
        choose(await documents.chooseSource());
        return;
      }
      if (!transfer) {
        inspect(await documents.inspect(source.ticket, pw));
        password("");
        return;
      }
      await documents.restore(transfer.plan, old, separate);
      return done(
        undefined,
        separate ? "已保存到新位置。" : "恢复成功，请打开密码本。",
      );
    }
    if (!doc) return;
    switch (command) {
      case "duplicate":
        if (!copyName.trim()) throw Error("请输入副本名称。");
        await documents.duplicate(doc, copyName, old, pw, repeat);
        return done(doc, "副本已保存到密码本列表。");
      case "update":
        return done(
          await documents.update(doc, header, description),
          "密码本信息已更新",
        );
      case "hint":
        return done(await documents.hint(doc, pw, hint), "提示已更新");
      case "verify":
        await documents.verify(doc);
        return done(doc, "文件完整性检查通过");
      case "backup":
        await documents.backup(doc);
        return done(doc, "加密文件已备份");
      case "remove":
        if (!confirmDelete) {
          setConfirmDelete(true);
          return;
        }
        await documents.remove(doc, pw);
        return done(undefined, "密码本已删除");
      case "rekey":
        await documents.rekey(
          doc,
          old,
          pw,
          repeat,
          replaceHint ? hint : undefined,
        );
        return done(undefined, "主密码已修改，请重新打开。");
    }
  };
  return (
    <Modal
      title={titles[command]}
      cancel={cancel}
      submit={submit}
      label={
        command === "open"
          ? "打开"
          : command === "inspect"
            ? transfer
              ? "确认恢复"
              : source
                ? "验证来源"
                : "选择文件"
            : confirmDelete
              ? "永久删除"
              : "确认"
      }
    >
      {(command === "create" || command === "update") && (
        <>
          <JuInput
            label="密码本名称"
            value={header.name}
            onChange={(e) => setHeader({ ...header, name: e.target.value })}
          />
          <div className={s.inline}>
            <JuSelect
              label="图标"
              options={options(["书", "家", "锁", "星", "云", "钥"])}
              value={header.icon}
              onValueChange={(icon) => setHeader({ ...header, icon })}
            />
            <label>
              颜色{" "}
              <input
                type="color"
                value={header.color}
                onChange={(e) =>
                  setHeader({ ...header, color: e.target.value })
                }
              />
            </label>
          </div>
          <p>名称、图标和颜色会显示在列表中，说明和所有记录均加密。</p>
          <JuTextarea
            label="说明（加密）"
            value={description}
            onChange={(e) => describe(e.target.value)}
          />
        </>
      )}
      {command === "open" && <strong>{entry?.header?.name}</strong>}
      {command === "duplicate" && (
        <>
          <p>
            为「{doc?.header.name}
            」创建独立的加密副本，原密码本保持打开。副本不包含原密码提示。
          </p>
          <JuInput
            label="副本名称"
            value={copyName}
            onChange={(e) => setCopyName(e.target.value)}
          />
          <Password label="当前主密码" value={old} onChange={setOld} />
        </>
      )}
      {command === "inspect" && !transfer && (
        <p>
          {source
            ? `「${source.name}」· 修订 ${source.revision}，请验证该本的主密码。`
            : "请选择原始加密文件，验证通过后再确认恢复位置。"}
        </p>
      )}
      {command === "remove" && (
        <p className={s.error}>
          将永久删除「{doc?.header.name}
          」及其全部记录，无法撤销。独立备份保留。
          {confirmDelete ? "请再次确认。" : ""}
        </p>
      )}
      {command === "rekey" && (
        <>
          <p>旧备份仍可用原密码打开。改密成功后需重新打开密码本。</p>
          <Password label="当前主密码" value={old} onChange={setOld} />
        </>
      )}
      {!transfer &&
        (command !== "inspect" || source) &&
        [
          "open",
          "create",
          "inspect",
          "hint",
          "remove",
          "rekey",
          "duplicate",
        ].includes(command) && (
          <Password
            label={pair ? "新主密码" : "主密码"}
            value={pw}
            onChange={password}
          />
        )}
      {pair && (
        <Password label="确认主密码" value={repeat} onChange={setRepeat} />
      )}
      {command === "rekey" && (
        <JuCheckbox
          label="同时修改辅助提示（留空清除）"
          checked={replaceHint}
          onCheckedChange={setReplaceHint}
        />
      )}
      {(command === "create" || command === "hint" || replaceHint) && (
        <JuInput
          label="辅助提示（可留空）"
          hint="仅作遮掩，请勿包含密码、构造规则或秘密。"
          value={hint}
          onChange={(e) => setHint(e.target.value)}
        />
      )}
      {command === "open" && hint && <p>提示：{hint}</p>}
      {command === "backup" && (
        <p>
          将「{doc?.header.name}
          」的已验证加密原件复制到新文件。请选择未使用的文件名。
        </p>
      )}
      {command === "verify" && <p>重新核对磁盘版本并验证全部记录。</p>}
      {transfer && (
        <>
          <strong>
            {transfer.name} · 修订 {transfer.revision}
          </strong>
          <p>来源：{transfer.source}</p>
          {transfer.exists ? (
            <>
              <p>
                相同标识已存在。覆盖后原文件无法撤销，建议先备份。损坏的原件请保留。
              </p>
              <JuCheckbox
                label="恢复到新的空位置"
                checked={separate}
                onCheckedChange={chooseSeparate}
              />
              {!separate && (
                <Password
                  label="被覆盖密码本的主密码"
                  value={old}
                  onChange={setOld}
                />
              )}
            </>
          ) : (
            <p>将作为新文件加入密码本列表。</p>
          )}
        </>
      )}
    </Modal>
  );
}
export function CopyDialog({
  doc,
  initial,
  ttl,
  cancel,
  done,
}: {
  doc: Opened;
  initial: Selection;
  ttl: number;
  cancel: () => void;
  done: (r: Receipt) => void;
}) {
  const [selection, set] = useState(initial);
  const [plan, prepare] = useState<Plan>();
  const [pw, password] = useState("");
  const [error, fail] = useState("");
  const root = doc.data.nodes.find((n) => n.id === selection.root);
  const records = doc.data.nodes.filter(
    (n) =>
      n.id === root?.id ||
      n.parent === root?.id ||
      n.id === root?.parent ||
      !root,
  );
  const accounts = records.filter((n) => n.kind === "account");
  const summary = plan?.summary;
  useEffect(() => {
    let live = true;
    void documents.prepare(doc, selection).then(
      (p) => {
        if (live) prepare(p);
      },
      (e) => {
        if (live) fail(message(e));
      },
    );
    return () => {
      live = false;
    };
  }, [doc, selection]);
  function update(next: Selection) {
    set(next);
    password("");
    prepare(undefined);
    fail("");
  }
  const fields = records.flatMap((n) => n.fields).filter((f) => f.display);
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
  return (
    <Modal
      title={
        selection.field
          ? "确认复制"
          : !root
            ? "复制整本明文"
            : root.kind === "account"
              ? "复制本账号明文"
              : "复制条目明文"
      }
      cancel={cancel}
      disabled={!plan}
      label={
        selection.includeFields ||
        selection.excludeHighRisk ||
        selection.includeNodes
          ? "复制所选资料"
          : "确认复制"
      }
      submit={async () => {
        if (!plan) return;
        try {
          done(await documents.publish(doc, plan.plan, true, ttl, pw));
        } catch (e) {
          update({ ...selection });
          throw e;
        }
      }}
    >
      {!selection.field && (
        <>
          <JuCheckbox
            label="排除高风险字段"
            checked={selection.excludeHighRisk}
            onCheckedChange={(excludeHighRisk) =>
              update({ ...selection, excludeHighRisk })
            }
          />
          {accounts.length > 1 && (
            <details>
              <summary>选择账号</summary>
              {accounts.map((a, i) => (
                <JuCheckbox
                  key={a.id}
                  label={`账号 ${i + 1}`}
                  checked={selection.includeNodes?.includes(a.id) ?? true}
                  onCheckedChange={() =>
                    update({
                      ...selection,
                      includeNodes: toggle(
                        selection.includeNodes ?? accounts.map((v) => v.id),
                        a.id,
                      ),
                    })
                  }
                />
              ))}
            </details>
          )}
          <details>
            <summary>选择字段</summary>
            {fields.map((f, i) => (
              <JuCheckbox
                key={f.id}
                label={`${i + 1} · ${f.label}`}
                checked={selection.includeFields?.includes(f.id) ?? true}
                onCheckedChange={() =>
                  update({
                    ...selection,
                    includeFields: toggle(
                      selection.includeFields ?? fields.map((v) => v.id),
                      f.id,
                    ),
                  })
                }
              />
            ))}
          </details>
        </>
      )}
      {error && <p className={s.error}>{error}</p>}
      {summary && (
        <>
          <p>
            {summary.services} 个条目，{summary.accounts} 个账号，
            {summary.fields} 个字段，其中 {summary.highRisk} 个高风险字段。
          </p>
          {Object.entries(summary.warnings).map(([status, n]) => (
            <p key={status}>
              {status}：{n} 个账号
            </p>
          ))}
          <p>其他应用可能读取或永久保存这些明文。请确认复制范围和粘贴位置。</p>
          {summary.reauth && <Password value={pw} onChange={password} />}
        </>
      )}
    </Modal>
  );
}
