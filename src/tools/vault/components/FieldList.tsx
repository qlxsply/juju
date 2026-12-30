import { useEffect, useRef } from "react";
import { JuOverflowText, JuActionIcon } from "../../../components/ju";
import type { Field, Row } from "../domain/types";
import s from "../vault.module.css";
const windowsDefaultDoubleClickMs = 500;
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
export function FieldList({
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
                text={f.label + (f.risk && f.hidden ? " · 查看需验证" : "")}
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
