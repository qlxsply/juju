// Both WebView2 and the browser preview support the web clipboard.
export async function writeClipboardText(text: string) {
    if (!navigator.clipboard?.writeText) throw new Error("当前环境无法写入剪贴板。");
    await navigator.clipboard.writeText(text);
}
