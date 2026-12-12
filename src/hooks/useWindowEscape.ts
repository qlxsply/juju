import { useEffect } from "react";
import { matchesShortcut } from "../sdk/shortcuts";

/** Let the active overlay or an in-progress operation consume Escape before closing a window. */
export function useWindowEscape(onClose: () => void, key: string) {
    useEffect(() => {
        const overlayEvents = new WeakSet<KeyboardEvent>();
        const capture = (event: KeyboardEvent) => {
            if (!matchesShortcut(key, event)) return;
            if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"], .air-datepicker.-active-, [role="combobox"][aria-expanded="true"]')) {
                overlayEvents.add(event);
            }
        };
        const handle = (event: KeyboardEvent) => {
            if (!matchesShortcut(key, event) || event.repeat || event.defaultPrevented || overlayEvents.has(event)) return;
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
    }, [onClose, key]);
}
