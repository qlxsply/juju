import { useState } from "react";
import {
  JuActionIcon,
  JuButton as Button,
  JuCheckbox,
  JuIconButton,
  JuInput,
  JuSelect,
  JuTextarea,
} from "../../components/ju";
import type { Content, Field, Row } from "../../sdk/protected-documents";
import { Modal } from "./Dialogs";
import {
  entryTypes,
  cardTypes,
  databasePorts,
  isSecret,
  makeField,
  options,
  requiresEncryption,
  statuses,
} from "./model";
import rules from "./protected-document.json";
import s from "./vault.module.css";

export type Edit = { data: Content; id: string; fresh?: boolean };

function PropertySelect({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: string;
  choices: string[];
  onChange: (value: string) => void;
}) {
  const [manual, setManual] = useState(
    () => !!value && !choices.includes(value),
  );
  return (
    <>
      <JuSelect
        ariaLabel={label}
        value={manual ? "other" : value}
        options={[
          { label: "未设置", value: "" },
          ...options(choices),
          { label: "其他", value: "other" },
        ]}
        onValueChange={(next) => {
          setManual(next === "other");
          onChange(next === "other" ? "" : next);
        }}
      />
      {manual && (
        <JuInput
          label={`其他${label}`}
          labelHidden
          value={value}
          autoComplete="off"
          placeholder={`输入${label}`}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </>
  );
}

export function Editor({
  edit,
  change,
  save,
  cancel,
}: {
  edit: Edit;
  change: (edit: Edit) => void;
  save: () => Promise<void>;
  cancel: () => void;
}) {
  const [drag, setDrag] = useState<{ id: string; target: number }>();
  const { data, id } = edit;
  const row = data.nodes.find((n) => n.id === id)!;
  const account = row.kind === "account";
  const title = account ? "账号" : "条目";
  const update = (next: Row) => {
    const updated = { ...next, updated: new Date().toISOString() };
    const nodes = data.nodes.map((n) => (n.id === id ? updated : n));
    change({ ...edit, data: { ...data, nodes } });
  };
  const modify = (field: Field, patch: Partial<Field>) => {
    const fields = row.fields.map((f) => {
      if (f === field) return { ...f, ...patch };
      if (
        field.role === "数据库类型" &&
        patch.value &&
        f.role === "port" &&
        (!f.value || f.value === databasePorts[field.value ?? ""]) &&
        Object.hasOwn(databasePorts, patch.value)
      )
        return { ...f, value: databasePorts[patch.value] };
      return f;
    });
    update({ ...row, fields });
  };
  const move = (from: number, to: number) => {
    if (from === to || !row.fields[to]) return;
    const fields = [...row.fields];
    fields.splice(from, 1);
    fields.splice(to, 0, row.fields[from]);
    update({ ...row, fields });
  };
  const append = () => {
    const field = makeField();
    update({ ...row, fields: [...row.fields, field] });
    requestAnimationFrame(() => document.getElementById(field.id)?.focus());
  };
  return (
    <Modal
      wide={account}
      tabFields={!account}
      title={`${edit.fresh ? "新增" : "编辑"}${title}`}
      cancel={cancel}
      submit={save}
      label="保存"
    >
      {row.kind === "service" ? (
        <>
          <JuSelect
            label="类型"
            value={row.props.type}
            options={options(entryTypes)}
            onValueChange={(type) =>
              update({ ...row, props: { ...row.props, type } })
            }
          />
          <JuInput
            label="名称"
            required
            value={row.props.name}
            onChange={(e) =>
              update({ ...row, props: { ...row.props, name: e.target.value } })
            }
          />
          <JuTextarea
            label="说明"
            value={row.props.description}
            onChange={(e) =>
              update({
                ...row,
                props: { ...row.props, description: e.target.value },
              })
            }
          />
        </>
      ) : (
        <>
          {!edit.fresh && (
            <JuSelect
              label="状态"
              value={row.props.status}
              options={options(statuses)}
              onValueChange={(status) => update({ ...row, props: { status } })}
            />
          )}
          <div className={s.fields}>
            <div className={s.columns} aria-hidden="true">
              <span />
              <span>名称</span>
              <span>值</span>
              <span>保存加密</span>
              <span>隐藏</span>
            </div>
            {row.fields.map((f, i) => {
              const fixed = f.kind === "固定";
              const choices =
                f.role === "卡类型"
                  ? cardTypes
                  : f.role === "数据库类型"
                    ? Object.keys(databasePorts)
                    : undefined;
              const source = row.fields.find(
                (other) => other.id === f.reference,
              );
              const forcedHidden = !!(
                f.reauth ||
                f.risk ||
                rules.highRisk.includes(f.label) ||
                source?.hidden
              );
              const secret =
                forcedHidden ||
                rules.secret.includes(f.kind) ||
                rules.secret.includes(f.role) ||
                isSecret(f.label);
              const mandatory =
                f.role !== "custom" ||
                !!source ||
                requiresEncryption(f.label) ||
                !!secret;
              const replace = (value: string) =>
                modify(f, {
                  value,
                  reference: null,
                  retain: undefined,
                  display: undefined,
                });
              const multiline =
                ["多行", "密钥文本", "多选"].includes(f.kind) ||
                ["备注", "remark"].includes(f.label) ||
                f.value?.includes("\n");
              const input = {
                label: f.label || `属性值 ${i + 1}`,
                autoComplete: "off",
                spellCheck: false,
                placeholder: source
                  ? `引用：${source.label}`
                  : f.value === null && f.display
                    ? "已保存"
                    : "",
                value: source ? "" : (f.value ?? ""),
              };
              return (
                <div
                  key={f.id}
                  className={s.field}
                  data-property={i}
                  data-dragging={drag?.id === f.id}
                  data-drop={drag?.target === i && drag.id !== f.id}
                >
                  <JuIconButton
                    size="compact"
                    data-drag-handle
                    label={`调整${f.label}顺序`}
                    tabIndex={-1}
                    title="拖动排序"
                    onPointerDown={(e) => {
                      if (e.button !== 0 || !e.isPrimary) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDrag({ id: f.id, target: i });
                    }}
                    onPointerMove={(e) => {
                      if (!e.currentTarget.hasPointerCapture(e.pointerId))
                        return;
                      const rows =
                        e.currentTarget.parentElement?.parentElement?.querySelectorAll<HTMLElement>(
                          "[data-property]",
                        );
                      if (!rows?.length) return;
                      const target = Array.from(rows).findIndex(
                        (el) => e.clientY < el.getBoundingClientRect().bottom,
                      );
                      const index = target < 0 ? rows.length - 1 : target;
                      rows[index].scrollIntoView({ block: "nearest" });
                      setDrag({ id: f.id, target: index });
                    }}
                    onPointerUp={() => {
                      if (drag?.id === f.id) move(i, drag.target);
                      setDrag(undefined);
                    }}
                    onLostPointerCapture={() => setDrag(undefined)}
                  >
                    <JuActionIcon name="drag" />
                  </JuIconButton>
                  {fixed ? (
                    <span className={s.label}>{f.label}</span>
                  ) : (
                    <JuInput
                      id={f.id}
                      tabIndex={-1}
                      label={`属性名称 ${i + 1}`}
                      labelHidden
                      value={f.label}
                      placeholder="属性名称"
                      autoComplete="off"
                      onChange={(e) => {
                        const label = e.target.value;
                        modify(f, {
                          label,
                          hidden: f.hidden || isSecret(label),
                          searchable: f.searchable && !isSecret(label),
                          plaintext:
                            !!f.plaintext && !requiresEncryption(label),
                        });
                      }}
                    />
                  )}
                  <div
                    data-vault-fields
                    className={`${s.valueInput} ${secret ? s.sensitive : ""}`}
                  >
                    {choices && !secret && !source ? (
                      <PropertySelect
                        label={input.label}
                        value={input.value}
                        choices={choices}
                        onChange={replace}
                      />
                    ) : multiline ? (
                      <JuTextarea
                        {...input}
                        rows={1}
                        onChange={(e) => replace(e.target.value)}
                      />
                    ) : (
                      <JuInput
                        {...input}
                        labelHidden
                        type={secret ? "password" : "text"}
                        onClear={
                          input.value || f.display || source
                            ? () => replace("")
                            : undefined
                        }
                        onChange={(e) => replace(e.target.value)}
                      />
                    )}
                  </div>
                  <JuCheckbox
                    ariaLabel={`加密${f.label}`}
                    disabled={mandatory}
                    checked={!f.plaintext}
                    onCheckedChange={(encrypted) =>
                      modify(f, { plaintext: !encrypted })
                    }
                  />
                  <JuCheckbox
                    ariaLabel={`隐藏${f.label}`}
                    checked={forcedHidden || f.hidden}
                    disabled={forcedHidden}
                    onCheckedChange={(hidden) => modify(f, { hidden })}
                  />
                  {!fixed && (
                    <JuIconButton
                      size="compact"
                      label={`删除${f.label || "属性"}`}
                      disabled={row.fields.some(
                        (other) => other.reference === f.id,
                      )}
                      onClick={() =>
                        update({
                          ...row,
                          fields: row.fields.filter((other) => other !== f),
                        })
                      }
                    >
                      <JuActionIcon name="delete" />
                    </JuIconButton>
                  )}
                </div>
              );
            })}
          </div>
          <div className={s.actions}>
            <Button variant="ghost" size="compact" onClick={append}>
              <JuActionIcon name="add" />
              添加属性
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
