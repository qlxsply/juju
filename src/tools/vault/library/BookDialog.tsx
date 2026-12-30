import { useEffect, useState, useRef } from "react";
import {
  JuInput,
  JuSelect,
  JuTextarea,
  focusFirstInvalidField,
} from "../../../components/ju";
import { Modal, Password } from "../components/Dialogs";
import type { Header, Opened } from "../domain/types";
import { BookIconPicker } from "./BookIcon";
import { DocumentError } from "../../../sdk/protected-documents";
import { documents } from "../session/documents";
import { policyOf, message, type Preferences } from "../model";
import s from "../vault.module.css";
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

export type Command = "create" | "update" | "rekey" | "remove";

const titles = {
  create: "新建密码本",
  update: "密码本信息",
  rekey: "修改主密码",
  remove: "删除密码本",
};
export function BookDialog({
  command,
  doc,
  settings,
  cancel,
  done,
}: {
  command: Command;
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
  const needsPassword = pair || command === "remove";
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
      title={titles[command]}
      cancel={cancel}
      submit={submit}
      label={confirmDelete ? "永久删除" : "确认"}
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
                  hint="选填，明文保存在文件中。留空清除，请勿填写主密码。"
                  value={hint}
                  onChange={(e) => setHint(e.target.value)}
                />
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
