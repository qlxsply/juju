import { useRef, useState, type PointerEvent, type MouseEvent } from "react";
import type { Row, RowMove } from "../domain/types";
import { captureDrag } from "../../../sdk/operation";

interface DragOrigin {
  pointer: number;
  y: number;
  scroll: number;
  view: Element;
  gap: number;
  id: string;
}

function insertionAt(
  e: PointerEvent,
  { view, gap }: DragOrigin,
  rows: Row[],
  index: number,
): RowMove | undefined {
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  if (!hit || !view.contains(hit)) return;
  const anchor =
    hit.closest<HTMLElement>("[data-vault-row]") ??
    document
      .elementFromPoint(e.clientX, e.clientY - gap)
      ?.closest<HTMLElement>("[data-vault-row]");
  const target = anchor?.dataset.vaultRow;
  if (!anchor || !target) return;
  const to = rows.findIndex((row) => row.id === target);
  if (to < 0 || to === index) return;
  const rect = anchor.getBoundingClientRect();
  const middle = rect.top + rect.height / 2;
  const before = e.clientY < middle || (e.clientY === middle && to < index);
  const slot = before ? to : to + 1;
  if (slot === index || slot === index + 1) return;
  return { from: rows[index].id, target, side: before ? "before" : "after" };
}

export function useRowDrag(
  rows: Row[],
  busy: boolean,
  moveRow: (move: RowMove) => void,
) {
  const origin = useRef<DragOrigin | null>(null);
  const moved = useRef(false);
  const [drag, setDrag] = useState<{
    from: string;
    move?: RowMove;
    offset: number;
  }>();
  function cancel() {
    origin.current = null;
    setDrag(undefined);
  }
  return {
    item(index: number) {
      const row = rows[index];
      const active = drag?.from === row.id;
      return {
        "data-vault-row": row.id,
        "data-dragging": active,
        "data-drop": drag?.move?.target === row.id ? drag.move.side : undefined,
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
          const item = e.currentTarget.closest("[data-vault-row]");
          if (!view || !item) return;
          origin.current = {
            pointer: e.pointerId,
            y: e.clientY,
            scroll: view.scrollTop,
            view,
            gap: parseFloat(getComputedStyle(item).marginBottom),
            id: row.id,
          };
          captureDrag(
            e.target instanceof HTMLElement ? e.target : e.currentTarget,
            e.pointerId,
            cancel,
          );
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
            move: insertionAt(e, start, rows, index),
            offset: dy + view.scrollTop - start.scroll,
          });
        },
        onPointerUp(e: PointerEvent) {
          const start = origin.current;
          if (!start || start.pointer !== e.pointerId) return;
          if (!busy && moved.current && start.id === row.id) {
            const move = insertionAt(e, start, rows, index);
            if (move) moveRow(move);
          }
          cancel();
        },
        onPointerCancel: cancel,
        onLostPointerCapture: cancel,
      };
    },
  };
}
