import { useEffect } from "react";
import { invoke } from "../../services/invoke";

export function TrayMenu() {
    const act = (action: string) => {
        void invoke("tray_menu_action", { action }).catch((error: unknown) => console.error("托盘菜单操作失败", error));
    };
    useEffect(() => {
        const handleKey = (event: KeyboardEvent) => {
            const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tray-menu button"));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === "Escape") {
                event.preventDefault();
                act("dismiss");
            } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && buttons.length) {
                event.preventDefault();
                const offset = event.key === "ArrowDown" ? 1 : -1;
                buttons[(index + offset + buttons.length) % buttons.length].focus();
            }
        };
        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, []);
    return <nav className="tray-menu" aria-label="JuJu 托盘菜单">
        <button type="button" autoFocus onClick={() => act("show")}>JuJu</button>
        <button type="button" onClick={() => act("settings")}>设置</button>
        <div className="tray-menu-separator" role="separator" />
        <button type="button" onClick={() => act("exit")}>退出</button>
    </nav>;
}
