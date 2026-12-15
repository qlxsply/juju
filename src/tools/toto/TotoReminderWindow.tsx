import { useCallback, useEffect, useRef, useState } from "react";
import { matchesShortcut } from "../../sdk/shortcuts";
import { totoFixedClose } from "./model";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { JuButton, JuScrollArea, JuText } from "../../components/ju";
import { closeCurrentToolWindow } from "../../services/desktop";
import { loadTotoItems, resolveTotoReminder, type TotoItem } from "./client";
import { useWindowDrag } from "../../hooks/useWindowDrag";
import { windowReadiness } from "../../services/window-readiness";
import { toolCloseCoordinator } from "../../services/tool-close";

export function TotoReminderWindow() {
    const id = new URLSearchParams(window.location.search).get("key") ?? "";
    const [item, setItem] = useState<TotoItem | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const resolvedRef = useRef(false);
    const startWindowDrag = useWindowDrag();
    useEffect(() => toolCloseCoordinator.register("toto-reminder", (reason) =>
        reason === "window" || !busyRef.current), []);
    useEffect(() => {
        if (item?.reminder_status === "待确认") return windowReadiness.mark("reminder-data");
    }, [item]);

    const refresh = useCallback(async () => {
        try {
            const items = await loadTotoItems();
            setItem(items.find((entry) => entry.id === id) ?? null);
        } catch (reason) {
            setError(String(reason));
        }
    }, [id]);

    useEffect(() => {
        let disposed = false;
        let unmark: (() => void) | undefined;
        if (!isTauri()) {
            void loadTotoItems().then((items) => {
                if (!disposed) setItem(items.find((entry) => entry.id === id) ?? null);
            }).catch((reason: unknown) => { if (!disposed) setError(String(reason)); });
            return () => { disposed = true; };
        }
        void listen("toto:reminder-changed", () => void refresh()).then((unlisten) => {
            if (disposed) unlisten();
            else {
                stop = unlisten;
                unmark = windowReadiness.mark("reminder-updates");
                void refresh();
            }
        });
        let stop: (() => void) | undefined;
        return () => { disposed = true; unmark?.(); stop?.(); };
    }, [id, refresh]);

    const resolve = useCallback(async (snooze: boolean) => {
        if (busyRef.current || (!resolvedRef.current && !item?.reminder_at)) return;
        busyRef.current = true;
        setBusy(true);
        try {
            if (!resolvedRef.current) {
                await resolveTotoReminder(id, item?.reminder_at, snooze);
                resolvedRef.current = true;
            }
            await closeCurrentToolWindow();
        } catch (reason) {
            setError(String(reason));
            setBusy(false);
            busyRef.current = false;
        }
    }, [id, item]);

    const resolveRef = useRef(resolve);
    useEffect(() => { resolveRef.current = resolve; }, [resolve]);

    useEffect(() => {
        if (!isTauri()) return;
        let disposed = false;
        let stop: (() => void) | undefined;
        let unmark: (() => void) | undefined;
        void getCurrentWindow().listen("app:request-tool-window-close", () => {
            void resolveRef.current(false);
        }).then((unlisten) => {
            if (disposed) unlisten();
            else {
                stop = unlisten;
                unmark = windowReadiness.mark("reminder-close");
            }
        });
        return () => { disposed = true; unmark?.(); stop?.(); };
    }, []);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (matchesShortcut(totoFixedClose.value, event)) {
                event.preventDefault();
                void resolve(false);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [resolve]);

    return (
        <div className="toto-reminder-window">
            <header className="ju-dialog-heading toto-reminder-heading draggable-titlebar" onMouseDown={startWindowDrag}>
                <div className="ju-dialog-title">提醒</div>
            </header>
            <JuScrollArea as="main" className="toto-reminder-body">
                {item ? <dl className="toto-item-detail">{[
                    ["事项内容", item.content],
                    ["计划时间", item.planned_at ?? "无"],
                    ["备注", item.notes || "无"],
                ].map(([label, value]) => <div key={label}><dt><JuText>{label}</JuText></dt><dd><JuText>{value}</JuText></dd></div>)}</dl> : <p>{error || "正在加载提醒…"}</p>}
                {error && <p role="alert">{error}</p>}
            </JuScrollArea>
            <footer className="ju-dialog-footer toto-reminder-actions">
                <JuButton variant="outline" disabled={busy || !item} onClick={() => void resolve(true)}>稍等</JuButton>
                <JuButton disabled={busy || !item} onClick={() => void resolve(false)}>收到</JuButton>
            </footer>
        </div>
    );
}
