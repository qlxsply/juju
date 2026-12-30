import { useEffect, useRef, useState, useId, type ReactNode } from "react";
import {
  JuDialog,
  JuButton,
  JuInput,
  JuIconButton,
  JuActionIcon,
  JuMessageIcon,
} from "../../../components/ju";
import { message } from "../model";
import { tabField } from "../session/keyboard";
import s from "../vault.module.css";
export function Modal({
  title,
  cancel,
  children,
  submit,
  label = "确认",
  wide = false,
  tabFields = false,
  discard,
}: {
  title: string;
  cancel: () => void;
  children: ReactNode;
  submit: () => Promise<void>;
  label?: string;
  wide?: boolean;
  tabFields?: boolean;
  discard?: () => Promise<void>;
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
  useEffect(() => {
    if (error)
      document.dispatchEvent(
        new CustomEvent("juju:show-validation", { detail: messageId }),
      );
  }, [error, messageId]);
  const running = useRef(false);
  const [action, setAction] = useState<"submit" | "discard">();
  const busy = action !== undefined;
  const run = async (choice: "submit" | "discard") => {
    if (running.current) return;
    running.current = true;
    setAction(choice);
    setError("");
    try {
      if (choice === "discard") await discard?.();
      else await submit();
    } catch (e) {
      setError(message(e));
    } finally {
      running.current = false;
      setAction(undefined);
    }
  };
  return (
    <JuDialog
      title={title}
      titleAccessory={
        <JuMessageIcon
          fieldId={messageId}
          messages={error ? [{ level: "error", text: error }] : []}
        />
      }
      open
      className={wide ? s.wide : undefined}
      onOpenChange={(open) => {
        if (!open && !running.current) cancel();
      }}
      footer={
        <>
          {discard && (
            <JuButton
              variant="destructive"
              disabled={busy}
              loading={action === "discard"}
              onClick={() => void run("discard")}
            >
              放弃并关闭
            </JuButton>
          )}
          <JuButton variant="outline" disabled={busy} onClick={cancel}>
            取消
          </JuButton>
          <JuButton
            loading={action === "submit"}
            disabled={busy}
            onClick={() => void run("submit")}
          >
            {label}
          </JuButton>
        </>
      }
    >
      <div
        ref={body}
        inert={busy}
        aria-busy={busy}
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
  feedbackId,
  readOnly,
  onCancelEdit,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  feedbackId?: string;
  readOnly?: boolean;
  onCancelEdit?: () => void;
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
        labelHidden={!!feedbackId}
        placeholder={feedbackId ? "请输入主密码" : undefined}
        aria-describedby={feedbackId}
        aria-invalid={!!error}
        readOnly={readOnly}
        onCancelEdit={onCancelEdit}
        required
        error={feedbackId ? undefined : error}
        hint={feedbackId || error ? undefined : "必填，主密码不保存。"}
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
