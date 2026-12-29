import { useRef, useState } from "react";
import { BookLock } from "lucide-react";
import {
  JuScrollArea,
  JuActionIcon,
  JuButton,
  JuTooltip,
} from "../../components/ju";
import { WindowActions } from "../../components/shell/WindowFrame";
import type { Entry } from "../../sdk/protected-documents";
import { BookIcon } from "./BookIcon";
import s from "./vault.module.css";

export function Books({
  entries,
  sorting,
  open,
  create,
  reorder,
}: {
  entries: Entry[];
  sorting: boolean;
  open: (entry: Entry) => void;
  create: () => void;
  reorder: (next: Entry[]) => void;
}) {
  const books = useRef<HTMLDivElement>(null);
  const pointer = useRef<{
    x: number;
    y: number;
    scrollTop: number;
    id: number;
    selecting: boolean;
  } | null>(null);
  const moved = useRef(false);
  const [drag, setDrag] = useState<{
    from: number;
    to: number;
    x: number;
    y: number;
  }>();
  const move = (from: number, to: number) => {
    if (sorting || from === to || !entries[to]) return;
    const next = [...entries];
    next.splice(from, 1);
    next.splice(to, 0, entries[from]);
    reorder(next);
  };
  function cancel() {
    pointer.current = null;
    setDrag(undefined);
  }
  return (
    <>
      <WindowActions>
        <div className={s.toolbar}>
          <JuButton
            variant="outline"
            size="compact"
            onClick={create}
            tabIndex={-1}
          >
            <JuActionIcon name="add" />
            新建
          </JuButton>
        </div>
      </WindowActions>
      <JuScrollArea className={s.scroll} tabIndex={-1} label="密码本列表">
        <div ref={books} className={s.books} data-moving={!!drag}>
          {!entries.length && (
            <div className={s.empty}>
              <BookLock size={44} />
              <h2>还没有密码本</h2>
            </div>
          )}
          {entries.map((item, i) => {
            const card = (
              <button
                key={item.id}
                tabIndex={-1}
                disabled={!item.header}
                className={s.book}
                data-book={i}
                data-dragging={drag?.from === i}
                style={
                  drag?.from === i
                    ? { transform: `translate(${drag.x}px, ${drag.y}px)` }
                    : undefined
                }
                data-drop={drag?.to === i && drag.from !== i}
                onKeyDown={(e) => {
                  if (e.defaultPrevented || e.nativeEvent.isComposing) return;
                  if (e.key === "Escape" && pointer.current) {
                    e.preventDefault();
                    cancel();
                    return;
                  }
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0 || !e.isPrimary) return;
                  moved.current = false;
                  if (sorting) return;
                  const selecting =
                    e.target instanceof HTMLElement &&
                    !!e.target.closest("strong");
                  pointer.current = {
                    x: e.clientX,
                    y: e.clientY,
                    scrollTop:
                      books.current?.closest(".ju-scroll-viewport")
                        ?.scrollTop ?? 0,
                    id: e.pointerId,
                    selecting,
                  };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const start = pointer.current;
                  const grid = books.current?.closest(".ju-scroll-viewport");
                  if (!start || start.id !== e.pointerId || !grid) return;
                  if (
                    !moved.current &&
                    Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5
                  )
                    return;
                  moved.current = true;
                  const rect = grid.getBoundingClientRect();
                  if (e.clientY < rect.top) grid.scrollTop -= 16;
                  if (e.clientY > rect.bottom) grid.scrollTop += 16;
                  const over = document
                    .elementFromPoint(e.clientX, e.clientY)
                    ?.closest<HTMLElement>("[data-book]");
                  const to = over ? Number(over.dataset.book) : i;
                  if (start.selecting && to === i) return;
                  start.selecting = false;
                  window.getSelection()?.removeAllRanges();
                  setDrag({
                    from: i,
                    to,
                    x: e.clientX - start.x,
                    y: e.clientY - start.y + grid.scrollTop - start.scrollTop,
                  });
                }}
                onPointerUp={(e) => {
                  if (pointer.current?.id !== e.pointerId) return;
                  if (drag) move(drag.from, drag.to);
                  cancel();
                }}
                onLostPointerCapture={cancel}
                onPointerCancel={cancel}
                onClick={(e) => {
                  if (
                    e.detail &&
                    (moved.current || !window.getSelection()?.isCollapsed)
                  )
                    return;
                  open(item);
                }}
              >
                {item.header ? (
                  <BookIcon
                    value={item.header.icon}
                    color={item.header.color}
                  />
                ) : (
                  <BookLock size={40} aria-hidden />
                )}
                <strong>{item.header?.name ?? "文件损坏或版本不支持"}</strong>
              </button>
            );
            if (!item.description?.trim()) return card;
            return (
              <JuTooltip
                key={item.id}
                delayDuration={200}
                content={
                  <div className={s.description}>{item.description}</div>
                }
              >
                {card}
              </JuTooltip>
            );
          })}
        </div>
      </JuScrollArea>
    </>
  );
}
