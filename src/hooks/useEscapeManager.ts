import { useLayoutEffect } from "react";
import { activeDialog, currentOperation, type Cancel } from "../sdk/operation";
import { cancelFieldEdit } from "./useDraftField";

/** One dispatch per key press. Radix owns dismissal and focus restoration for
 * its portals; delegation never falls through to another layer on key bubble. */
export function useEscapeManager(close: Cancel) {
    useLayoutEffect(() => {
        let busy = false;
        const consume = (event: KeyboardEvent, cancel?: Cancel) => {
            event.stopImmediatePropagation();
            event.preventDefault();
            if (!cancel) return;
            busy = true;
            void (async () => {
                try { await cancel(); }
                catch (error) { console.error("无法取消当前操作：", error); }
                finally { busy = false; }
            })();
        };
        const handle = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (event.isComposing || event.keyCode === 229) {
                event.stopImmediatePropagation();
                return;
            }
            if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) {
                // Radix otherwise dismisses on modified Escape as well. Keep propagating
                // so that shortcut capture and assigned combinations still receive it.
                if (document.querySelector("[data-juju-layer]")) event.preventDefault();
                return;
            }
            if (busy || event.repeat || event.defaultPrevented) return consume(event);
            if (document.querySelector('[data-juju-layer="popup"]:not([data-state=closed])')) return;
            const top = activeDialog();
            const transient = currentOperation("popup", top) ?? currentOperation("interaction", top);
            if (transient) return consume(event, transient);
            const target = document.activeElement;
            if (target instanceof HTMLElement && (!top || top.contains(target))) {
                const edit = cancelFieldEdit(target);
                if (edit) return consume(event, edit);
                const row = target.parentElement?.closest<HTMLElement>("tr[tabindex]");
                if (row && target.tabIndex === -1) return consume(event, () => row.focus({ preventScroll: true }));
                if (target.closest(".monaco-editor")) {
                    // Monaco consumes its own find, suggestion and multiple-cursor states.
                    window.setTimeout(() => {
                        if (!event.defaultPrevented && document.activeElement === target) target.blur();
                    }, 0);
                    return;
                }
            }
            const action = currentOperation("operation", top) ?? currentOperation("task", top);
            if (action) return consume(event, action);
            if (top) return;
            consume(event, close);
        };
        window.addEventListener("keydown", handle, true);
        return () => window.removeEventListener("keydown", handle, true);
    }, [close]);
}
