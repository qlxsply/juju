import { useEffect } from "react";

export const tabField =
  '[data-vault-fields] :is(input:not([type="hidden"],[type="checkbox"],[type="radio"]),input[type="radio"]:checked,textarea,[role="combobox"]):enabled:not([readonly])';

export function useVaultKeyboard() {
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (event.key === "Tab") {
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        // 对话框和标题栏分别挂载，按最上层对话框中的字段顺序循环。
        const dialog = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-juju-layer="dialog"]:not([aria-hidden="true"])',
          ),
        ).at(-1);
        event.preventDefault();
        if (!dialog) return;
        const fields = Array.from(
          dialog.querySelectorAll<HTMLElement>(tabField),
        ).filter((el) => el.getClientRects().length);
        if (!fields.length) return;
        if (event.shiftKey) fields.reverse();
        const direction = event.shiftKey
          ? Node.DOCUMENT_POSITION_PRECEDING
          : Node.DOCUMENT_POSITION_FOLLOWING;
        const next =
          target instanceof Node && dialog.contains(target)
            ? fields.find(
                (field) => target.compareDocumentPosition(field) & direction,
              )
            : undefined;
        (next ?? fields[0]).focus();
        return;
      }
      if (!(target instanceof HTMLElement) || target.matches(tabField)) return;
      if (
        target.closest(
          'button,summary,[role="button"],[role="menuitem"],[role="menu"]',
        ) &&
        ["Enter", " ", "ArrowUp", "ArrowDown", "Home", "End"].includes(
          event.key,
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    document.addEventListener("keydown", handle, true);
    return () => document.removeEventListener("keydown", handle, true);
  }, []);
}
