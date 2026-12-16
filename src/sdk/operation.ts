import { useLayoutEffect, useRef } from "react";

export type Cancel = () => void | Promise<void>;
type Kind = "operation" | "task" | "interaction" | "popup";

// Each WebView has its own module instance. A layer stays registered until its
// owner actually exits, including while a task is aborting or cannot be aborted.
export function activeDialog() {
    const dialogs = document.querySelectorAll<HTMLElement>('[data-juju-layer="dialog"]:not([data-state=closed])');
    return dialogs.item(dialogs.length - 1);
}

const layers: { kind: Kind; cancel: Cancel; dialog: HTMLElement | null }[] = [];

export function registerOperation(cancel: Cancel, kind: Kind = "operation") {
    const layer = { kind, cancel, dialog: activeDialog() };
    layers.push(layer);
    return () => {
        const index = layers.indexOf(layer);
        if (index >= 0) layers.splice(index, 1);
    };
}

export function currentOperation(kind: Kind, dialog: HTMLElement | null) {
    for (let index = layers.length - 1; index >= 0; index--) {
        const layer = layers[index];
        if (layer.kind === kind && layer.dialog === dialog) return layer.cancel;
    }
}

/** Release pointer capture before any subsequent pointerup can commit the drag. */
export function captureDrag(element: HTMLElement, pointer: number, rollback: () => void) {
    element.setPointerCapture(pointer);
    const finish = (event: PointerEvent) => {
        if (event.pointerId !== pointer) return;
        unregister();
        document.removeEventListener("lostpointercapture", finish, true);
        document.removeEventListener("pointerup", finish, true);
        document.removeEventListener("pointercancel", finish, true);
    };
    const unregister = registerOperation(() => {
        rollback();
        if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer);
        unregister();
    }, "interaction");
    document.addEventListener("lostpointercapture", finish, true);
    document.addEventListener("pointerup", finish, true);
    document.addEventListener("pointercancel", finish, true);
}

export function useOperation({ active, cancel, kind = "operation" }: {
    active: boolean; cancel: Cancel; kind?: Kind;
}) {
    const latest = useRef(cancel);
    useLayoutEffect(() => { latest.current = cancel; });
    useLayoutEffect(() => {
        if (active) return registerOperation(() => latest.current(), kind);
    }, [active, kind]);
}
