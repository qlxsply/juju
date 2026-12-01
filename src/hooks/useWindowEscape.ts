import { useEffect } from "react";

/** Let the active overlay or an in-progress operation consume Escape before closing a window. */
export function useWindowEscape(onClose: () => void) {
    useEffect(() => {
        const overlayEvents = new WeakSet<KeyboardEvent>();
        const capture = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"], .air-datepicker.-active-, [role="combobox"][aria-expanded="true"]')) {
                overlayEvents.add(event);
            }
        };
        const handle = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
                || event.isComposing || event.repeat || event.defaultPrevented || overlayEvents.has(event)) return;
            const request = new Event("juju:cancel-active-operation", { cancelable: true });
            if (!window.dispatchEvent(request)) {
                event.preventDefault();
                return;
            }
            event.preventDefault();
            onClose();
        };
        window.addEventListener("keydown", capture, true);
        window.addEventListener("keydown", handle);
        return () => {
            window.removeEventListener("keydown", capture, true);
            window.removeEventListener("keydown", handle);
        };
    }, [onClose]);
}
