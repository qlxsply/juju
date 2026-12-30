import {
  JuContextMenu,
  JuActionIcon,
  JuIconButton,
  type JuMenuAction,
} from "../../../components/ju";
import type { Row } from "../domain/types";
import s from "../vault.module.css";
export function RowTools({
  row,
  edit,
  copy,
  changeStatus,
  remove,
}: {
  row: Row;
  edit: () => void;
  copy: () => void;
  changeStatus: (status: "弃用" | "注销") => void;
  remove: () => void;
}) {
  const label = row.kind === "account" ? "账号" : "项目";
  const actions: JuMenuAction[] = [
    { label: "编辑", onClick: edit },
    { label: "复制", onClick: copy },
  ];
  if (row.kind === "account" && row.props.status !== "注销") {
    if (row.props.status === "正常") {
      actions.push({ label: "弃用", onClick: () => changeStatus("弃用") });
    }
    actions.push({ label: "注销", onClick: () => changeStatus("注销") });
  }
  actions.push({
    label: "删除",
    danger: true,
    separator: true,
    onClick: remove,
  });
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
