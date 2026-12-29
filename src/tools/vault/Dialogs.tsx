import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  JuButton as Button,
  JuDialog,
  JuInput,
  JuIconButton,
  JuActionIcon,
  JuSelect,
  JuTextarea,
  JuMessageIcon,
  focusFirstInvalidField,
} from "../../components/ju";
import {
  documents,
  DocumentError,
  type Header,
  type Opened,
  type Entry,
  type Selection,
  type Plan,
  type Receipt,
} from "../../sdk/protected-documents";
import { policyOf, message, type Preferences } from "./model";
import { BookIconPicker } from "./BookIcon";
import s from "./vault.module.css";
import { tabField } from "./keyboard";

const colors = [
  ["青竹", "#168578"],
  ["松绿", "#15803d"],
  ["青柠", "#658509"],
  ["湖青", "#087e98"],
  ["海蓝", "#2563eb"],
  ["靛蓝", "#4f46e5"],
  ["紫藤", "#8044c9"],
  ["玫红", "#be3876"],
  ["朱红", "#c23b37"],
  ["橙黄", "#c65617"],
  ["琥珀", "#a56b08"],
  ["石墨", "#475569"],
].map(([label, value]) => ({ label, value, swatch: value }));

export type Command = "create" | "open" | "update" | "rekey" | "remove";

const titles = {
  create: "新建密码本",
  open: "打开密码本",
  update: "密码本信息",
  rekey: "修改主密码",
  remove: "删除密码本",
};
export function Modal({
  title,
  cancel,
  children,
  submit,
  label = "确认",
  wide = false,
  tabFields = false,
  extra,
  disabled = false,
  problem,
}: {
  title: string;
  cancel: () => void;
  children: ReactNode;
  submit: () => Promise<void>;
  label?: string;
  wide?: boolean;
  tabFields?: boolean;
  extra?: ReactNode;
  disabled?: boolean;
  problem?: string;
}) {
  const [error, setError] = useState("");
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const first = body.current?.querySelector<HTMLElement>(
        `${tabField}, input[type="password"]`,
      );
      first?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const messageId = useId();
  const issue = problem || error;
  useEffect(() => {
    if (issue)
      document.dispatchEvent(
        new CustomEvent("juju:show-validation", { detail: messageId }),
      );
  }, [issue, messageId]);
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
      titleAccessory={
        <JuMessageIcon
          fieldId={messageId}
          messages={issue ? [{ level: "error", text: issue }] : []}
        />
      }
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
        ref={body}
        className={s.stack}
        data-vault-fields={tabFields || undefined}
      >
        {children}
      </div>
    </JuDialog>
  );
}
export function Password({
  label = "主密码",
  value,
  onChange,
  error,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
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
        required
        error={error}
        hint={error ? undefined : "必填，主密码不保存。"}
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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fields = useRef<HTMLDivElement>(null);
  const [invalid, setInvalid] = useState<{
    field: "name" | "old" | "password" | "repeat";
    text: string;
  }>();
  useEffect(() => {
    if (invalid && fields.current) focusFirstInvalidField(fields.current);
  }, [invalid]);
  const colorOptions = colors.some((item) => item.value === header.color)
    ? colors
    : [
        { label: "原有颜色", value: header.color, swatch: header.color },
        ...colors,
      ];
  const pair = command === "create" || command === "rekey";
  const needsPassword = pair || ["open", "remove"].includes(command);
  const needsCurrent = command === "rekey";
  const submit = async () => {
    if ((command === "create" || command === "update") && !header.name.trim())
      return setInvalid({ field: "name", text: "请输入密码本名称。" });
    if (needsCurrent && !old)
      return setInvalid({ field: "old", text: "请输入当前主密码。" });
    if (needsPassword && !pw)
      return setInvalid({ field: "password", text: "请输入主密码。" });
    if (pair && pw !== repeat)
      return setInvalid({
        field: "repeat",
        text: repeat ? "两次输入的主密码不一致。" : "请再次输入主密码。",
      });
    try {
      await perform();
    } catch (e) {
      if (!(e instanceof DocumentError) || e.code !== "password") throw e;
      setInvalid({
        field: needsCurrent ? "old" : "password",
        text: message(e),
      });
    }
  };
  const perform = async () => {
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
        return setInvalid({
          field: "password",
          text: "主密码错误或验证信息已损坏。",
        });
      }
      return done(result);
    }
    if (!doc) return;
    switch (command) {
      case "update":
        return done(
          await documents.update(doc, header, description),
          "密码本信息已更新",
        );
      case "remove":
        if (!confirmDelete) {
          setConfirmDelete(true);
          return;
        }
        await documents.remove(doc, pw);
        return done(undefined, "密码本已删除");
      case "rekey":
        await documents.rekey(doc, old, pw, repeat, hint);
        return done(undefined, "主密码已修改，请重新打开。");
    }
  };
  return (
    <Modal
      title={
        command === "open" ? `打开「${entry?.header?.name}」` : titles[command]
      }
      cancel={cancel}
      submit={submit}
      label={command === "open" ? "打开" : confirmDelete ? "永久删除" : "确认"}
    >
      <div
        className={s.stack}
        ref={fields}
        data-vault-fields={
          command === "create" || command === "update" || undefined
        }
        onInput={() => setInvalid(undefined)}
      >
        {(command === "create" || command === "update") && (
          <>
            <JuInput
              label="密码本名称"
              required
              hint="必填，公开存储。"
              error={invalid?.field === "name" ? invalid.text : undefined}
              value={header.name}
              onChange={(e) => setHeader({ ...header, name: e.target.value })}
            />
            <div className={s.grid}>
              <BookIconPicker
                value={header.icon}
                color={header.color}
                onChange={(icon) => setHeader({ ...header, icon })}
              />
              <JuSelect
                label="颜色"
                options={colorOptions}
                value={header.color}
                onValueChange={(color) => setHeader({ ...header, color })}
              />
            </div>
            <JuTextarea
              label="说明"
              hint="选填，新增或修改的说明以明文保存，未打开密码本也可查看。"
              value={description}
              onChange={(e) => describe(e.target.value)}
            />
          </>
        )}
        {command === "remove" && (
          <p className={s.error}>
            将永久删除「{doc?.header.name}
            」及其全部记录，无法撤销。
            {confirmDelete ? "请再次确认。" : ""}
          </p>
        )}
        {command === "rekey" && (
          <p>辅助提示将一并更新，留空即清除。修改后请用新密码重新打开。</p>
        )}
        {needsCurrent && (
          <Password
            label="当前主密码"
            value={old}
            onChange={setOld}
            error={invalid?.field === "old" ? invalid.text : undefined}
          />
        )}
        {needsPassword && (
          <div
            className={s.stack}
            data-vault-fields={needsCurrent || undefined}
          >
            <Password
              label={pair ? "新主密码" : "主密码"}
              error={invalid?.field === "password" ? invalid.text : undefined}
              value={pw}
              onChange={password}
            />
            {pair && (
              <>
                <Password
                  label="确认主密码"
                  value={repeat}
                  onChange={setRepeat}
                  error={invalid?.field === "repeat" ? invalid.text : undefined}
                />
                <JuInput
                  label="辅助提示"
                  hint="选填，使用公共密钥加密。留空清除，请勿填写主密码。"
                  value={hint}
                  onChange={(e) => setHint(e.target.value)}
                />
              </>
            )}
          </div>
        )}
        {command === "open" && hint && <p>提示：{hint}</p>}
      </div>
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
  return (
    <Modal
      title={selection.root ? "验证主密码后复制" : "确认复制"}
      cancel={cancel}
      disabled={!plan}
      problem={error}
      label="确认复制"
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
