import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "./JuExplorer.css";
import { captureDrag } from "../../sdk/operation";

export function JuSplitter({ label, first, second, initial = 280, min = 200, minSecond = 320 }: {
    label: string; first: ReactNode; second: ReactNode; initial?: number; min?: number; minSecond?: number;
}) {
    const root = useRef<HTMLDivElement>(null);
    const offset = useRef(0);
    const [width, setWidth] = useState(initial);
    const [available, setAvailable] = useState(initial + minSecond);
    useLayoutEffect(() => {
        const element = root.current!;
        const observer = new ResizeObserver(([entry]) => setAvailable(Math.max(0, entry.contentRect.width - 9)));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const lower = Math.min(min, Math.floor(available * 0.45));
    const upper = Math.max(lower, available - minSecond);
    const clamp = (value: number) => Math.round(Math.max(lower, Math.min(value, upper)));
    const size = clamp(width);
    return <div className="ju-splitter" ref={root} style={{ gridTemplateColumns: `${size}px 9px minmax(0, 1fr)` }}>
        <div className="ju-split-pane">{first}</div>
        <div role="separator" tabIndex={-1} aria-label={label} aria-orientation="vertical"
            aria-valuemin={lower} aria-valuemax={upper} aria-valuenow={size} aria-valuetext={`${size} 像素`}
            onPointerDown={event => {
                if (event.button !== 0) return;
                event.preventDefault();
                offset.current = event.clientX - size;
                captureDrag(event.currentTarget, event.pointerId, () => setWidth(width));
            }}
            onPointerMove={event => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(clamp(event.clientX - offset.current));
            }}
            onDoubleClick={() => setWidth(initial)}
            onKeyDown={event => {
                const next = { ArrowLeft: size - 10, ArrowRight: size + 10, Home: lower, End: upper, Enter: initial };
                if (!Object.hasOwn(next, event.key)) return;
                event.preventDefault();
                setWidth(clamp(next[event.key as keyof typeof next]));
            }} />
        <div className="ju-split-pane">{second}</div>
    </div>;
}
