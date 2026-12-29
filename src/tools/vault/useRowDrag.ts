import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type MouseEvent,
} from "react";
import type { Row } from "../../sdk/protected-documents";

function rowAt(e: PointerEvent) {
  return document
    .elementFromPoint(e.clientX, e.clientY)
    ?.closest<HTMLElement>("[data-vault-row]")?.dataset.vaultRow;
}

export function useRowDrag<T extends Row>(
  rows: T[],
  busy: boolean,
  swap: (from: T, to: T) => void,
) {
  const origin = useRef<{
    pointer: number;
    y: number;
    scroll: number;
    view: Element;
    id: string;
  } | null>(null);
  const moved = useRef(false);
  const [drag, setDrag] = useState<{
    from: string;
    to?: string;
    offset: number;
  }>();
  function cancel() {
    origin.current = null;
    setDrag(undefined);
  }
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        origin.current &&
        !event.isComposing &&
        !event.defaultPrevented
      ) {
        event.preventDefault();
        cancel();
      }
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, []);
  return {
    item(index: number) {
      const row = rows[index];
      const active = drag?.from === row.id;
      return {
        "data-vault-row": row.id,
        "data-dragging": active,
        "data-drop": !active && drag?.to === row.id,
        style: active
          ? { transform: `translateY(${drag.offset}px)` }
          : undefined,
      };
    },
    handle(index: number) {
      const row = rows[index];
      return {
        onClickCapture(e: MouseEvent) {
          if (
            moved.current &&
            e.detail &&
            e.target instanceof Element &&
            !e.target.closest("[data-row-tools]")
          ) {
            e.preventDefault();
            e.stopPropagation();
          }
        },
        onPointerDown(e: PointerEvent<HTMLElement>) {
          moved.current = false;
          if (
            busy ||
            !e.isPrimary ||
            e.button !== 0 ||
            !(e.target instanceof Element) ||
            !e.currentTarget.contains(e.target) ||
            e.target.closest("[data-row-tools]")
          )
            return;
          const view = e.currentTarget.closest(".ju-scroll-viewport");
          if (!view) return;
          origin.current = {
            pointer: e.pointerId,
            y: e.clientY,
            scroll: view.scrollTop,
            view,
            id: row.id,
          };
          e.target.setPointerCapture(e.pointerId);
        },
        onPointerMove(e: PointerEvent) {
          const start = origin.current;
          if (!start || start.pointer !== e.pointerId || start.id !== row.id)
            return;
          const dy = e.clientY - start.y;
          if (!moved.current && Math.abs(dy) < 6) return;
          moved.current = true;
          window.getSelection()?.removeAllRanges();
          const { view } = start;
          const rect = view.getBoundingClientRect();
          if (e.clientY < rect.top) view.scrollTop -= 16;
          if (e.clientY > rect.bottom) view.scrollTop += 16;
          setDrag({
            from: row.id,
            to: rowAt(e),
            offset: dy + view.scrollTop - start.scroll,
          });
        },
        onPointerUp(e: PointerEvent) {
          if (origin.current?.pointer !== e.pointerId) return;
          const id = rowAt(e);
          const target = rows.find((n) => n.id === id);
          if (
            !busy &&
            moved.current &&
            target &&
            origin.current.id === row.id &&
            target.id !== row.id
          )
            swap(row, target);
          cancel();
        },
        onPointerCancel: cancel,
        onLostPointerCapture: cancel,
      };
    },
  };
}
