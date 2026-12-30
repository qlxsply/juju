import { useEffect, useState, useId, useRef } from "react";
import { JuButton, JuDialog, JuTooltip } from "../../../components/ju";
import { Password } from "../components/Dialogs";
import type { Entry, Opened } from "../domain/types";
import { documents } from "../session/documents";
import { policyOf, message, passwordError, type Preferences } from "../model";
import s from "../vault.module.css";
export function UnlockDialog({
  entry,
  settings,
  cancel,
  done,
}: {
  entry: Entry;
  settings: Preferences;
  cancel: () => void;
  done: (doc: Opened) => void;
}) {
  const [pw, password] = useState("");
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);
  const feedbackId = useId();
  const body = useRef<HTMLDivElement>(null);
  function focusPassword() {
    body.current?.querySelector("input")?.focus({ preventScroll: true });
  }
  useEffect(focusPassword, []);
  async function unlock() {
    if (busy) return;
    focusPassword();
    if (!pw) return setError("请输入主密码。");
    setBusy(true);
    try {
      const result = await documents.open(entry, pw, policyOf(settings));
      if ("failed" in result) {
        password("");
        setHint(result.hint ?? "");
        setError(passwordError);
      } else done(result);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const feedback = [error, hint && `提示：${hint}`].filter(Boolean).join(" ");
  return (
    <JuDialog
      open
      title={entry.header?.name ?? "打开密码本"}
      className={s.unlock}
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
      footer={
        <>
          <JuButton variant="outline" disabled={busy} onClick={cancel}>
            取消
          </JuButton>
          <JuButton loading={busy} onClick={() => void unlock()}>
            打开
          </JuButton>
        </>
      }
    >
      <div
        ref={body}
        onKeyDown={(event) => {
          if (
            !(event.target instanceof HTMLInputElement) ||
            event.key !== "Enter" ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.repeat ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          void unlock();
        }}
      >
        <Password
          value={pw}
          feedbackId={feedbackId}
          onCancelEdit={() => {
            if (!busy) cancel();
          }}
          readOnly={busy}
          error={error}
          onChange={(value) => {
            password(value);
            setError("");
          }}
        />
        <JuTooltip content={<div className={s.unlockDetail}>{feedback}</div>}>
          <div id={feedbackId} role="status" className={s.unlockFeedback}>
            {error && <span>{error} </span>}
            {hint && `提示：${hint}`}
          </div>
        </JuTooltip>
      </div>
    </JuDialog>
  );
}
