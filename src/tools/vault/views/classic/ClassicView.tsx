import { useMemo, type ComponentProps, type ReactNode } from "react";
import { Layers } from "lucide-react";
import {
  JuActionIcon,
  JuBadge,
  JuButton,
  JuContextMenu,
  JuOverflowText,
  JuScrollArea,
  type JuMenuAction,
} from "../../../../components/ju";
import type { Service, Account, Row } from "../../domain/types";
import { FieldList } from "../../components/FieldList";
import { rowName } from "../../model";
import { useRowDrag } from "../../components/useRowDrag";
import { ServiceList } from "../../components/ServiceList";
import s from "../../vault.module.css";
const goldenAngle = 180 * (3 - Math.sqrt(5));
export function ClassicView({
  services,
  service,
  related,
  current,
  busy,
  choose,
  swap,
  toolsFor,
  add,
  close,
  bookMenu,
  fieldActions,
}: {
  services: Service[];
  service?: Service;
  related: Account[];
  current?: Row;
  busy: boolean;
  choose: (id: string) => void;
  swap: (a: Row, b: Row) => void;
  toolsFor: (row: Row) => ReactNode;
  add: (parent?: Service) => void;
  close: () => void;
  bookMenu: JuMenuAction[];
  fieldActions: Omit<ComponentProps<typeof FieldList>, "row">;
}) {
  const { copyText } = fieldActions;
  const hues = useMemo(
    () =>
      new Map(
        [...related]
          .sort(
            (a, b) =>
              a.created.localeCompare(b.created) || a.id.localeCompare(b.id),
          )
          .map((row, i) => [row.id, (218 + i * goldenAngle) % 360]),
      ),
    [related],
  );

  const accountDrag = useRowDrag(related, busy, swap);

  return (
    <div className={s.workspace}>
      <aside className={s.rail}>
        <div className={s.railHead}>
          <h2>
            条目 <JuBadge>{services.length}</JuBadge>
          </h2>
          <JuButton size="compact" onClick={() => add()}>
            <JuActionIcon name="add" />
            新增条目
          </JuButton>
        </div>
        <ServiceList
          services={services}
          selected={service}
          busy={busy}
          choose={choose}
          swap={swap}
          tools={toolsFor}
          copyText={copyText}
        />
        <div className={s.bookBar}>
          <JuContextMenu trigger="click" actions={bookMenu}>
            <JuButton variant="ghost" size="compact">
              <JuActionIcon name="more" />
              管理密码本
            </JuButton>
          </JuContextMenu>
          <JuButton variant="outline" size="compact" onClick={close}>
            关闭密码本
          </JuButton>
        </div>
      </aside>
      <JuScrollArea
        as="section"
        label="账号列表"
        tabIndex={-1}
        className={s.detail}
        key={service?.id}
      >
        {!service ? (
          <div className={s.empty}>
            <Layers size={40} />
            <h2>添加第一个条目</h2>
          </div>
        ) : (
          <>
            <div className={s.sectionHead}>
              <h2>
                账号 <JuBadge>{related.length}</JuBadge>
              </h2>
              <JuButton size="compact" onClick={() => add(service)}>
                <JuActionIcon name="add" />
                新增账号
              </JuButton>
            </div>
            {related.map((row, index) => (
              <article
                className={s.card}
                key={row.id}
                data-rows
                aria-label={rowName(row)}
                {...accountDrag.item(index)}
                onFocus={() => {
                  if (current !== row) choose(row.id);
                }}
                onClick={() => {
                  if (current !== row) choose(row.id);
                }}
              >
                <div className={s.titleRow} {...accountDrag.handle(index)}>
                  <span
                    className={s.avatar}
                    aria-hidden
                    style={{
                      backgroundColor: `hsl(${hues.get(row.id)} 65% 54%)`,
                    }}
                  />
                  <h3>
                    <JuOverflowText
                      text={rowName(row)}
                      copyText={copyText}
                      tabIndex={-1}
                    />
                  </h3>
                  {row.props.status && row.props.status !== "正常" && (
                    <JuBadge>{row.props.status}</JuBadge>
                  )}
                  {toolsFor(row)}
                </div>
                <FieldList row={row} {...fieldActions} />
              </article>
            ))}
          </>
        )}
      </JuScrollArea>
    </div>
  );
}
