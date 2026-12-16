import "./JuWindowControls.css";

interface Props {
    maximized?: boolean;
    onMinimize?: () => void;
    onToggleMaximize?: () => void;
    onClose: () => void;
    closeLabel?: string;
}

/** Window commands are supplied by the host. Omit a command to omit its button. */
export function JuWindowControls({ maximized, onMinimize, onToggleMaximize, onClose, closeLabel = "关闭" }: Props) {
    const toggleLabel = maximized ? "恢复窗口" : "最大化";
    return <div className="ju-window-controls" role="group" aria-label="窗口控制">
        {onMinimize && <button type="button" aria-label="最小化" title="最小化" onClick={onMinimize}>
            <svg viewBox="0 0 12 12" aria-hidden><path d="M1 6.5h10" /></svg>
        </button>}
        {onToggleMaximize && <button type="button" aria-label={toggleLabel} title={toggleLabel} onClick={onToggleMaximize}>
            <svg viewBox="0 0 12 12" aria-hidden>
                {maximized ? <><rect x="1.5" y="3.5" width="7" height="7" rx=".6" />
                    <path d="M3.5 2.5v-1h7v7h-1" /></> : <rect x="1.5" y="1.5" width="9" height="9" rx=".6" />}
            </svg>
        </button>}
        <button type="button" className="ju-window-close" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
            <svg viewBox="0 0 12 12" aria-hidden><path d="M1.5 1.5l9 9m0-9-9 9" /></svg>
        </button>
    </div>;
}
