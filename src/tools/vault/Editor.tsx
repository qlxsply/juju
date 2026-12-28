import { useState } from "react";
import {
  JuButton as Button,
  JuCheckbox,
  JuInput,
  JuSelect,
  JuTextarea,
} from "../../components/ju";
import type { Content, Field, Row } from "../../sdk/protected-documents";
import { Modal } from "./Dialogs";
import {
  applyTemplate,
  identities,
  kinds,
  makeField,
  options,
  statuses,
  templates,
  validate,
} from "./model";
import rules from "./protected-document.json";
import s from "./vault.module.css";

export type Edit = { data: Content; id: string; fresh?: boolean };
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
  const [expanded, expand] = useState("");
  const [newLabel, setLabel] = useState("");
  const [warning, warn] = useState("");
  const { data, id } = edit;
  const row = data.nodes.find((n) => n.id === id)!;
  const account = row.kind === "account";
  const service = row.kind === "service";
  const siblings = data.nodes.filter(
    (n) => n.parent === row.parent && n.kind === row.kind && n.id !== id,
  );
  const related = data.nodes.filter((n) => n.parent === id);
  const parents = data.nodes.filter(
    (n) => n.kind === (account ? "service" : "group"),
  );
  const parent = parents.find((n) => n.id === row.parent);
  const update = (patch: Partial<Row>, target = row) => {
    const updated = { ...target, ...patch, updated: new Date().toISOString() };
    const nodes = data.nodes.map((n) =>
      n.id === target.id
        ? updated
        : updated.props.primary &&
            updated.parent === n.parent &&
            updated.kind === n.kind
          ? { ...n, props: { ...n.props, primary: false } }
          : n,
    );
    change({ ...edit, data: { ...data, nodes } });
  };
  const props = (patch: Partial<Row["props"]>) =>
    update({ props: { ...row.props, ...patch } });
  const modify = (field: Field, patch: Partial<Field>) => {
    const fields = row.fields.map((f) =>
      f.id === field.id
        ? { ...f, ...patch }
        : patch.defaultLogin
          ? { ...f, defaultLogin: false }
          : patch.defaultPassword
            ? { ...f, defaultPassword: false }
            : f,
    );
    update({
      fields,
      ...("value" in patch && field.kind === "密码"
        ? { props: { ...row.props, passwordUpdated: new Date().toISOString() } }
        : {}),
    });
  };
  const append = (name: string) => {
    if (!name.trim()) return;
    const f = makeField(name);
    if (row.fields.some((v) => v.defaultPassword)) f.defaultPassword = false;
    update({ fields: [...row.fields, f] });
    expand(f.id);
    setLabel("");
  };
  const submit = async () => {
    validate(data);
    await save();
  };
  const title = account ? "账号" : service ? "条目" : "分组";
  return (
    <Modal
      wide
      title={`${edit.fresh ? "新增" : "编辑"}${title}`}
      cancel={cancel}
      submit={submit}
      label="保存"
    >
      <div className={s.grid}>
        <JuInput
          label={account ? "账号用途" : `${title}名称`}
          value={row.title}
          onChange={(e) => update({ title: e.target.value })}
        />
        {(account || (service && parents.length > 0)) && (
          <JuSelect
            label={account ? "所属条目" : "分组"}
            value={row.parent ?? "none"}
            options={[
              ...(!account ? [{ label: "未分组", value: "none" }] : []),
              ...parents.map((n) => ({ label: n.title, value: n.id })),
            ]}
            onValueChange={(value) =>
              update({ parent: value === "none" ? null : value })
            }
          />
        )}
        {account && (
          <>
            <JuSelect
              label="模板（切换保留原字段）"
              value={row.template}
              options={options(Object.keys(templates))}
              onValueChange={(value) => update(applyTemplate(row, value))}
            />
            <JuSelect
              label="状态"
              value={row.props.status}
              options={options(statuses)}
              onValueChange={(status) => props({ status })}
            />
            <JuInput
              label="标签（逗号分隔）"
              value={row.props.tags}
              onChange={(e) => props({ tags: e.target.value })}
            />
            <div className={s.actions}>
              <JuCheckbox
                label="默认账号"
                checked={row.props.primary}
                onCheckedChange={(primary) => props({ primary })}
              />
              <JuCheckbox
                label="收藏"
                checked={row.props.favorite}
                onCheckedChange={(favorite) => props({ favorite })}
              />
            </div>
          </>
        )}
      </div>
      {account && siblings.length > 0 && (
        <>
          {siblings.map((n) => (
            <JuInput
              key={n.id}
              label="同一条目的其他账号用途"
              value={n.title}
              onChange={(e) => update({ title: e.target.value }, n)}
            />
          ))}
          {siblings.some((n) => n.title === row.title) && (
            <p className={s.error}>同一条目存在相同用途，请注意区分。</p>
          )}
        </>
      )}
      {service && related.length > 0 && (
        <p>更改公共信息将影响 {related.length} 个账号。</p>
      )}
      {account && parent && (
        <div className={s.actions}>
          {parent.fields
            .filter(
              (f) => f.display && !row.fields.some((v) => v.role === f.role),
            )
            .map((f) => (
              <Button
                key={f.id}
                size="compact"
                variant="outline"
                onClick={() => append(f.role)}
              >
                覆盖{f.label}
              </Button>
            ))}
        </div>
      )}
      {row.fields.map((f, i) => {
        const set = (patch: Partial<Field>) => modify(f, patch);
        const replace = (value: string) =>
          set({
            value,
            reference: null,
            retain: undefined,
            display: undefined,
          });
        const move = (by: number) => {
          const fields = [...row.fields];
          fields.splice(i, 1);
          fields.splice(i + by, 0, f);
          update({ fields });
        };
        const secret =
          f.hidden ||
          f.reauth ||
          f.risk ||
          rules.secret.includes(f.kind) ||
          rules.secret.includes(f.role);
        const source = row.fields.find((v) => v.id === f.reference);
        const inherited =
          account && parent?.fields.some((v) => v.role === f.role);
        const placeholder = f.value === null ? "已保存，留空保留原值" : "";
        return (
          <section
            key={f.id}
            className={`${s.field} ${secret ? s.sensitive : ""}`}
          >
            <div className={s.inline}>
              {source ? (
                <div>
                  <b>{f.label}</b>
                  <p>引用：{source.label}</p>
                </div>
              ) : f.kind === "布尔" || f.kind === "单选" ? (
                <JuSelect
                  label={f.label}
                  value={f.value ?? ""}
                  options={[
                    { label: "空", value: "" },
                    ...options(
                      f.kind === "布尔" ? ["true", "false"] : (f.choices ?? []),
                    ),
                  ]}
                  onValueChange={replace}
                />
              ) : f.kind === "多选" ? (
                <div>
                  <b>{f.label}</b>
                  <div className={s.actions}>
                    {f.choices?.map((c, j) => {
                      const chosen = f.value?.split("\n").filter(Boolean) ?? [];
                      return (
                        <JuCheckbox
                          key={j}
                          label={c}
                          checked={chosen.includes(c)}
                          onCheckedChange={(v) =>
                            replace(
                              (v
                                ? [...chosen, c]
                                : chosen.filter((x) => x !== c)
                              ).join("\n"),
                            )
                          }
                        />
                      );
                    })}
                  </div>
                </div>
              ) : ["多行", "密钥文本"].includes(f.kind) ? (
                <JuTextarea
                  label={f.label}
                  rows={3}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={placeholder}
                  value={f.value ?? ""}
                  onChange={(e) => replace(e.target.value)}
                />
              ) : (
                <JuInput
                  label={f.label}
                  autoComplete="off"
                  spellCheck={false}
                  type={
                    secret
                      ? "password"
                      : f.kind === "日期"
                        ? "date"
                        : f.kind === "日期时间"
                          ? "datetime-local"
                          : "text"
                  }
                  placeholder={placeholder}
                  value={f.value ?? ""}
                  onChange={(e) => replace(e.target.value)}
                />
              )}
              <Button
                variant="outline"
                onClick={() => expand(expanded === f.id ? "" : f.id)}
              >
                {expanded === f.id ? "收起" : "字段设置"}
              </Button>
            </div>
            {expanded === f.id && (
              <>
                <div className={s.grid}>
                  <JuInput
                    label="字段名"
                    value={f.label}
                    onChange={(e) => set({ label: e.target.value })}
                  />
                  <JuSelect
                    label="类型"
                    value={f.kind}
                    options={options(kinds)}
                    onValueChange={(kind) =>
                      set({
                        kind,
                        hidden: f.hidden || kind === "密码",
                        reauth: f.reauth || kind === "密钥文本",
                      })
                    }
                  />
                  <JuSelect
                    label="引用来源"
                    value={f.reference ?? "none"}
                    options={[
                      { value: "none", label: "独立值" },
                      ...row.fields
                        .filter((v) => v !== f)
                        .map((v) => ({ value: v.id, label: v.label })),
                    ]}
                    onValueChange={(v) =>
                      v === "none"
                        ? replace("")
                        : set({ reference: v, value: null, retain: undefined })
                    }
                  />
                  {(f.kind === "单选" || f.kind === "多选") && (
                    <JuTextarea
                      label="选项（每行一个）"
                      value={f.choices?.join("\n") ?? ""}
                      onChange={(e) =>
                        set({ choices: e.target.value.split("\n") })
                      }
                    />
                  )}
                  {account && (
                    <JuSelect
                      label="业务角色"
                      value={f.role}
                      options={options([
                        ...new Set([
                          f.role,
                          ...identities,
                          "登录密码",
                          ...rules.highRisk,
                        ]),
                      ])}
                      onValueChange={(role) =>
                        set({
                          role,
                          reauth: f.reauth || rules.highRisk.includes(role),
                          hidden: f.hidden || rules.secret.includes(role),
                          defaultPassword: false,
                        })
                      }
                    />
                  )}
                </div>
                <div className={s.actions}>
                  {source && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        source.value !== null
                          ? replace(source.value)
                          : set({
                              value: null,
                              reference: null,
                              retain: source.id,
                              hidden: true,
                              reauth:
                                f.risk ||
                                f.reauth ||
                                source.risk ||
                                source.reauth,
                              searchable: false,
                            })
                      }
                    >
                      解绑并保留原值
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => replace("")}>
                    {source ? "解绑并清空" : "清空"}
                  </Button>
                  <JuCheckbox
                    label="隐藏"
                    checked={f.hidden}
                    onCheckedChange={(hidden) => set({ hidden })}
                  />
                  <JuCheckbox
                    label="再次验证"
                    checked={f.reauth}
                    onCheckedChange={(reauth) => set({ reauth })}
                  />
                  {account && (
                    <JuCheckbox
                      label="默认登录标识"
                      checked={f.defaultLogin}
                      disabled={secret}
                      onCheckedChange={(defaultLogin) => set({ defaultLogin })}
                    />
                  )}
                  {account && f.role === "登录密码" && (
                    <JuCheckbox
                      label="默认登录密码"
                      checked={f.defaultPassword}
                      onCheckedChange={(defaultPassword) =>
                        set({ defaultPassword })
                      }
                    />
                  )}
                </div>
                <div className={s.actions}>
                  <Button
                    variant="ghost"
                    disabled={!i}
                    onClick={() => move(-1)}
                  >
                    上移
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={i === row.fields.length - 1}
                    onClick={() => move(1)}
                  >
                    下移
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (row.fields.some((v) => v.reference === f.id)) {
                        warn("请先解除或替换引用此字段的记录。");
                        return;
                      }
                      warn("");
                      update({
                        fields: row.fields.filter((v) => v.id !== f.id),
                      });
                    }}
                  >
                    {inherited ? "恢复继承" : "删除字段"}
                  </Button>
                </div>
              </>
            )}
          </section>
        );
      })}
      {(account || service) && (
        <div className={s.inline}>
          <JuInput
            label="自定义字段"
            placeholder="输入字段名"
            value={newLabel}
            onChange={(e) => setLabel(e.target.value)}
          />
          <Button variant="outline" onClick={() => append(newLabel)}>
            添加字段
          </Button>
        </div>
      )}
      {warning && <p role="alert">{warning}</p>}
      {row.fields.some((f) => f.reauth || f.risk) && (
        <p>
          集中保存私钥、证件号、恢复码等资料存在风险。查看或复制高风险字段时须重新验证。
        </p>
      )}
    </Modal>
  );
}
