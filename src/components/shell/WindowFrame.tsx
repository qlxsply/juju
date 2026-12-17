import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { JuWindowControls } from "../ju/JuWindowControls";
import { useWindowDrag } from "../../hooks/useWindowDrag";
import { windowTitle } from "../../services/environment";
import { isTauri } from "../../services/desktop";
import type { BuiltinWindow } from "../../tools/builtins";
import "./WindowFrame.css";

const actions = createContext<HTMLDivElement | null>(null);
const edges = ["North", "South", "East", "West", "NorthEast", "NorthWest", "SouthEast", "SouthWest"] as const;

/** Keep tool-specific commands in the tool's React tree, inside the host title bar. */
export function WindowActions({ children }: { children: ReactNode }) {
    const slot = useContext(actions);
    return slot && createPortal(children, slot);
}

function report(error: unknown) {
    console.error("窗口操作失败：", error);
}

export function WindowTitleBar({ title, icon, children, onClose, spec }: {
    title: string; icon: string; children?: ReactNode; onClose?: () => void | Promise<void>; spec?: BuiltinWindow;
}) {
    const drag = useWindowDrag();
    const [maximized, setMaximized] = useState(false);
    const resizable = !!spec && spec.resizable !== false;
    const minimize = spec?.capabilities?.includes("minimize") ?? resizable;
    useEffect(() => {
        if (!resizable || !isTauri()) return;
        const current = getCurrentWindow();
        let revision = 0;
        const sync = () => {
            const request = ++revision;
            void current.isMaximized().then(value => {
                if (revision === request) setMaximized(value);
            }).catch(report);
        };
        const listener = current.onResized(sync);
        sync();
        return () => { revision++; void listener.then(stop => stop()).catch(report); };
    }, [resizable]);
    const toggle = async () => {
        if (!isTauri() || !resizable) return;
        const current = getCurrentWindow();
        if (await current.isMaximized()) {
            await current.unmaximize();
            if (spec.restoreDefaultSize) {
                await current.setSize(new LogicalSize(spec.width, spec.height));
                await current.center();
            }
        } else await current.maximize();
    };
    return <>
        <header className="titlebar draggable-titlebar" onMouseDown={drag}>
            <div className="brand"><img className="app-brand-icon" src={icon} alt="" /><span>{windowTitle(title)}</span></div>
            {children}
            {onClose && <JuWindowControls maximized={maximized}
                onMinimize={minimize ? () => { if (isTauri()) void getCurrentWindow().minimize().catch(report); } : undefined}
                onToggleMaximize={resizable ? () => void toggle().catch(report) : undefined}
                onClose={() => void Promise.resolve(onClose()).catch(report)} />}
        </header>
        {resizable && isTauri() && !maximized && edges.map(edge =>
            <div key={edge} aria-hidden className="ju-window-edge" data-edge={edge}
                onMouseDown={event => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    void getCurrentWindow().startResizeDragging(edge).catch(report);
                }} />)}
    </>;
}

type FrameProps = {
    icon: string;
    children: ReactNode;
    onClose: () => void | Promise<void>;
} & ({ spec: BuiltinWindow; title?: never } | { title: string; spec?: never });

export function WindowFrame({ spec, title, icon, children, onClose }: FrameProps) {
    const [slot, setSlot] = useState<HTMLDivElement | null>(null);
    const [instanceTitle, setInstanceTitle] = useState<string>();
    useEffect(() => {
        if (spec?.keyed && isTauri()) void getCurrentWindow().title().then(setInstanceTitle).catch(report);
    }, [spec?.keyed]);
    return <div className="ju-tool-frame">
        <WindowTitleBar spec={spec} title={spec ? instanceTitle ?? spec.title : title} icon={icon} onClose={onClose}>
            <div className="ju-window-actions" ref={setSlot} />
        </WindowTitleBar>
        <div className="ju-tool-content"><actions.Provider value={slot}>{children}</actions.Provider></div>
    </div>;
}
