import {
  sensitiveClipboard,
  type Receipt,
} from "../../../sdk/protected-documents";

export function selectionClipboard(
  ttl: number,
  copied: (receipt: Receipt) => void,
  failed: (error: unknown) => void,
) {
  const transfer = (event: ClipboardEvent | KeyboardEvent, cut: boolean) => {
    if (event.defaultPrevented || !sensitiveClipboard.copyText) return;
    const active = document.activeElement;
    const input =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement
        ? active
        : null;
    const start = input?.selectionStart ?? 0;
    const end = input?.selectionEnd ?? 0;
    const text =
      input && end > start
        ? input.value.slice(start, end)
        : cut
          ? undefined
          : window.getSelection()?.toString();
    if (!text) return;
    event.preventDefault();
    if (cut && (!input || input.readOnly || input.disabled)) return;
    void sensitiveClipboard.copyText(text, ttl).then((receipt) => {
      copied(receipt);
      // 等待剪贴板写入期间，焦点或选区可能已变化。
      if (
        !cut ||
        !input ||
        document.activeElement !== input ||
        input.selectionStart !== start ||
        input.selectionEnd !== end ||
        input.value.slice(start, end) !== text ||
        input.readOnly ||
        input.disabled
      )
        return;
      input.setRangeText("", start, end, "start");
      input.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "deleteByCut" }),
      );
    }, failed);
  };
  const clipboard = (event: ClipboardEvent) =>
    transfer(event, event.type === "cut");
  const passwordKey = (event: KeyboardEvent) => {
    if (
      !(event.target instanceof HTMLInputElement) ||
      event.target.type !== "password" ||
      event.isComposing ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      !event.ctrlKey
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "c" || key === "x") transfer(event, key === "x");
  };
  document.addEventListener("copy", clipboard);
  document.addEventListener("cut", clipboard);
  document.addEventListener("keydown", passwordKey);
  return () => {
    document.removeEventListener("copy", clipboard);
    document.removeEventListener("cut", clipboard);
    document.removeEventListener("keydown", passwordKey);
  };
}
