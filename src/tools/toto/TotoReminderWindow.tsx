import { clsx } from "clsx";
import toto from "./toto.module.css";
import reminder from "./reminder.module.css";
import { isDesktop, onAppEvent, onWindowEvent, windowKey, closeCurrentToolWindow } from "../../sdk/windows/host";
import { useCallback, useEffect, useRef, useState } from "react";
import { JuButton, JuScrollArea, JuText } from "../../components/ju";
import { loadTotoItems, resolveTotoReminder, type TotoItem } from "./client";
import { windowReadiness } from "../../sdk/windows/window-readiness";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";

export function TotoReminderWindow() {
    const id = windowKey();
    const [item, setItem] = useState<TotoItem | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const resolvedRef = useRef(false);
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
        if (!isDesktop()) {
            void loadTotoItems().then((items) => {
                if (!disposed) setItem(items.find((entry) => entry.id === id) ?? null);
            }).catch((reason: unknown) => { if (!disposed) setError(String(reason)); });
            return () => { disposed = true; };
        }
        void onAppEvent("toto:reminder-changed", () => void refresh()).then((unlisten) => {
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
        if (!isDesktop()) return;
        let disposed = false;
        let stop: (() => void) | undefined;
        let unmark: (() => void) | undefined;
        void onWindowEvent("app:request-tool-window-close", () => {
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

    return (
        <div className={reminder.reminderWindow}>
            <JuScrollArea as="main" className={reminder.reminderBody}>
                {item ? <dl className={toto.itemDetail}>{[
                    ["事项内容", item.content],
                    ["计划时间", item.planned_at ?? "无"],
                    ["备注", item.notes || "无"],
                ].map(([label, value]) => <div key={label}><dt><JuText>{label}</JuText></dt><dd><JuText>{value}</JuText></dd></div>)}</dl> : <p>{error || "正在加载提醒…"}</p>}
                {error && <p role="alert">{error}</p>}
            </JuScrollArea>
            <footer className={clsx("ju-dialog-footer", reminder.reminderActions)}>
                <JuButton variant="outline" disabled={busy || !item} onClick={() => void resolve(true)}>稍等</JuButton>
                <JuButton disabled={busy || !item} onClick={() => void resolve(false)}>收到</JuButton>
            </footer>
        </div>
    );
}
