import { useLayoutEffect, useRef, type KeyboardEventHandler, type PointerEvent, type ReactNode } from "react";
import { captureDrag } from "../../sdk/operation";
import "./JuScrollArea.css";

const axes = {
    x: { position: "scrollLeft", content: "scrollWidth", client: "clientWidth", offset: "left", length: "width", pointer: "clientX" },
    y: { position: "scrollTop", content: "scrollHeight", client: "clientHeight", offset: "top", length: "height", pointer: "clientY" },
} as const;
type Axis = keyof typeof axes;
const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));

function metrics(view: HTMLElement, track: HTMLElement, axis: Axis) {
    const dimension = axes[axis];
    const rect = track.getBoundingClientRect();
    const length = rect[dimension.length];
    const client = view[dimension.client];
    const content = view[dimension.content];
    const maximum = Math.max(0, content - client);
    const thumb = Math.min(length, Math.max(24, content ? length * client / content : length));
    return { rect, maximum, thumb, travel: length - thumb, dimension };
}

export function JuScrollArea({ as: Root = "div", label, children, className, tabIndex, onKeyDown }: {
    as?: "div" | "aside" | "main" | "section";
    label?: string;
    children: ReactNode;
    className?: string;
    tabIndex?: 0 | -1;
    onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
}) {
    const root = useRef<HTMLElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const horizontal = useRef<HTMLDivElement>(null);
    const vertical = useRef<HTMLDivElement>(null);
    const drag = useRef<{ pointer: number; axis: Axis; start: number; offset: number } | null>(null);

    useLayoutEffect(() => {
        const area = root.current!;
        const view = viewport.current!;
        const body = content.current!;
        const tracks = [["x", horizontal.current!], ["y", vertical.current!]] as const;
        let timer: ReturnType<typeof setTimeout>;
        let previousWidth = -1;
        const sync = () => {
            if (view.clientWidth !== previousWidth) {
                previousWidth = view.clientWidth;
                view.style.setProperty("--ju-viewport-width", `${previousWidth}px`);
            }
            const maximumX = view.scrollWidth - view.clientWidth;
            area.dataset.overflowX = String(maximumX > 0);
            area.dataset.overflowY = String(view.scrollHeight > view.clientHeight);
            area.dataset.covered = String(maximumX - view.scrollLeft > 0.5);
            for (const [axis, track] of tracks) {
                const { maximum, thumb, travel, dimension } = metrics(view, track, axis);
                const fraction = maximum ? clamp(view[dimension.position] / maximum, 1) : 0;
                track.style.setProperty("--ju-thumb-size", `${thumb}px`);
                track.style.setProperty("--ju-thumb-offset", `${fraction * travel}px`);
            }
        };
        const handleScroll = () => {
            sync();
            area.dataset.scrolling = "true";
            clearTimeout(timer);
            timer = setTimeout(() => { delete area.dataset.scrolling; }, 600);
        };
        const observer = new ResizeObserver(sync);
        observer.observe(view);
        observer.observe(body);
        // Wide tables can resize without changing the width of their wrapper.
        if (body.firstElementChild) observer.observe(body.firstElementChild);
        view.addEventListener("scroll", handleScroll, { passive: true });
        sync();
        return () => {
            observer.disconnect();
            view.removeEventListener("scroll", handleScroll);
            clearTimeout(timer);
        };
    }, []);

    function move(event: PointerEvent<HTMLDivElement>) {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId || !viewport.current) return;
        const view = viewport.current;
        const { maximum, travel, dimension } = metrics(view, event.currentTarget, current.axis);
        if (travel <= 0) return;
        const ratio = (event[dimension.pointer] - current.start) / travel;
        view[dimension.position] = clamp(current.offset + ratio * maximum, maximum);
    }

    function start(event: PointerEvent<HTMLDivElement>, axis: Axis) {
        if (event.button !== 0 || drag.current || !viewport.current || !root.current) return;
        const view = viewport.current;
        const track = event.currentTarget;
        const { rect, maximum, thumb, travel, dimension } = metrics(view, track, axis);
        if (travel <= 0 || !maximum) return;
        event.preventDefault();
        const start = event[dimension.pointer];
        const original = view[dimension.position];
        if (event.target === track) view[dimension.position] = clamp((start - rect[dimension.offset] - thumb / 2) / travel, 1) * maximum;
        drag.current = { pointer: event.pointerId, axis, start, offset: view[dimension.position] };
        root.current.dataset.dragging = axis;
        captureDrag(track, event.pointerId, () => {
            view[dimension.position] = original;
            drag.current = null;
            if (root.current) delete root.current.dataset.dragging;
        });
    }

    function finish(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        drag.current = null;
        if (root.current) delete root.current.dataset.dragging;
    }

    return <Root className={`ju-scroll-area${className ? ` ${className}` : ""}`} ref={element => { root.current = element; }}>
        <div className="ju-scroll-viewport" ref={viewport} role={label ? "region" : undefined}
            tabIndex={tabIndex} aria-label={label} onKeyDown={onKeyDown}>
            <div ref={content} className="ju-scroll-content">{children}</div>
        </div>
        {([["x", horizontal], ["y", vertical]] as const).map(([axis, ref]) => <div key={axis} ref={ref}
            className={`ju-scroll-track ju-scroll-track-${axis}`} aria-hidden="true"
            onPointerDown={event => start(event, axis)} onPointerMove={move}
            onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
            <span className="ju-scroll-thumb" />
        </div>)}
    </Root>;
}
