import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type KeyboardEventHandler, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import "./JuList.css";

export type JuListTone = "neutral" | "success" | "danger" | "warning";
export interface JuListColumn<T> {
    key: string;
    title: string;
    width?: number;
    minWidth?: number;
    align?: "left" | "center" | "right";
    fixed?: "right";
    field?: keyof T;
    render?: (row: T) => ReactNode;
}

interface JuListProps<T> {
    label: string;
    rows: readonly T[];
    rowKey: keyof T | ((row: T) => string | number);
    columns: readonly JuListColumn<T>[];
    emptyMessage?: string;
    appearance?: "status" | "striped";
    rowTone?: (row: T) => JuListTone;
    rowColors?: Partial<Record<JuListTone, string>>;
    maxHeight?: number | string;
    maxWidth?: number | string;
    rowHeight?: number;
    headerHeight?: number;
    selectedKey?: string | number | null;
    viewportTabIndex?: 0 | -1;
    onViewportKeyDown?: KeyboardEventHandler<HTMLDivElement>;
    rowNavigation?: {
        describedBy: string;
        onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>, index: number) => void;
        onClickCapture?: (event: MouseEvent<HTMLTableRowElement>, row: T) => void;
    };
    onRowClick?: (row: T) => void;
    onRowDoubleClick?: (row: T) => void;
}

type Axis = "x" | "y";
const tracks = {
    x: { position: "scrollLeft", content: "scrollWidth", client: "clientWidth", offset: "left", length: "width", pointer: "clientX" },
    y: { position: "scrollTop", content: "scrollHeight", client: "clientHeight", offset: "top", length: "height", pointer: "clientY" },
} as const;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function scrollMetrics(viewport: HTMLElement, track: HTMLElement, axis: Axis) {
    const dimension = tracks[axis];
    const rect = track.getBoundingClientRect();
    const length = rect[dimension.length];
    const client = viewport[dimension.client];
    const content = viewport[dimension.content];
    const maximum = Math.max(0, content - client);
    const thumb = Math.min(length, Math.max(24, content ? length * client / content : length));
    return { rect, maximum, thumb, travel: length - thumb, dimension };
}

function ListScrollArea({ label, children, tabIndex = 0, onKeyDown }: {
    label: string;
    children: ReactNode;
    tabIndex?: 0 | -1;
    onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
}) {
    const root = useRef<HTMLDivElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const horizontal = useRef<HTMLDivElement>(null);
    const vertical = useRef<HTMLDivElement>(null);
    const drag = useRef<{ pointer: number; axis: Axis; start: number; offset: number } | null>(null);

    useLayoutEffect(() => {
        const area = root.current!;
        const view = viewport.current!;
        const x = horizontal.current!;
        const y = vertical.current!;
        let timer: ReturnType<typeof setTimeout>;
        let previousX = view.scrollLeft;
        let previousY = view.scrollTop;
        let previousWidth = -1;
        const sync = () => {
            if (view.clientWidth !== previousWidth) {
                previousWidth = view.clientWidth;
                view.style.setProperty("--ju-list-viewport-width", `${previousWidth}px`);
            }
            const maximumX = view.scrollWidth - view.clientWidth;
            const maximumY = view.scrollHeight - view.clientHeight;
            area.dataset.overflowX = String(maximumX > 0);
            area.dataset.overflowY = String(maximumY > 0);
            area.dataset.covered = String(maximumX - view.scrollLeft > 0.5);
            for (const [axis, track] of [["x", x], ["y", y]] as const) {
                const { maximum, thumb, travel, dimension } = scrollMetrics(view, track, axis);
                const fraction = maximum ? clamp(view[dimension.position] / maximum, 0, 1) : 0;
                track.style.setProperty("--ju-thumb-size", `${thumb}px`);
                track.style.setProperty("--ju-thumb-offset", `${fraction * travel}px`);
            }
        };
        const handleScroll = () => {
            sync();
            if (view.scrollLeft !== previousX) area.dataset.scrollingX = "true";
            if (view.scrollTop !== previousY) area.dataset.scrollingY = "true";
            previousX = view.scrollLeft;
            previousY = view.scrollTop;
            clearTimeout(timer);
            timer = setTimeout(() => {
                delete area.dataset.scrollingX;
                delete area.dataset.scrollingY;
            }, 600);
        };
        const observer = new ResizeObserver(sync);
        observer.observe(view);
        if (content.current?.firstElementChild) observer.observe(content.current.firstElementChild);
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
        const { maximum, travel, dimension } = scrollMetrics(view, event.currentTarget, current.axis);
        if (travel <= 0) return;
        const ratio = (event[dimension.pointer] - current.start) / travel;
        view[dimension.position] = clamp(current.offset + ratio * maximum, 0, maximum);
    }

    function start(event: PointerEvent<HTMLDivElement>, axis: Axis) {
        if (event.button !== 0 || drag.current || !viewport.current || !root.current) return;
        const view = viewport.current;
        const track = event.currentTarget;
        const { rect, maximum, thumb, travel, dimension } = scrollMetrics(view, track, axis);
        if (travel <= 0 || !maximum) return;
        event.preventDefault();
        const start = event[dimension.pointer];
        if (event.target === track) view[dimension.position] = clamp((start - rect[dimension.offset] - thumb / 2) / travel, 0, 1) * maximum;
        drag.current = { pointer: event.pointerId, axis, start, offset: view[dimension.position] };
        root.current.dataset.dragging = axis;
        track.setPointerCapture(event.pointerId);
    }

    function finish(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        drag.current = null;
        if (root.current) delete root.current.dataset.dragging;
    }

    return <div className="ju-list-scroll" ref={root}>
        <div className="ju-list-viewport" ref={viewport} role="region" tabIndex={tabIndex} aria-label={`${label}滚动区域`}
            onKeyDown={onKeyDown}>
            <div ref={content} className="ju-list-scroll-content">{children}</div>
        </div>
        {([["x", horizontal], ["y", vertical]] as const).map(([axis, ref]) => <div key={axis} ref={ref}
            className={`ju-list-track ju-list-track-${axis}`} aria-hidden="true"
            onPointerDown={event => start(event, axis)} onPointerMove={move}
            onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
            <span className="ju-list-thumb" />
        </div>)}
    </div>;
}

export function JuList<T>({
    label, rows, rowKey, columns, emptyMessage = "暂无数据", appearance = "striped", rowTone, rowColors,
    maxHeight, maxWidth, rowHeight = 42, headerHeight = 36, selectedKey, viewportTabIndex, onViewportKeyDown,
    rowNavigation, onRowClick, onRowDoubleClick,
}: JuListProps<T>) {
    const sizes = columns.map(column => Math.max(column.width ?? 0, column.minWidth ?? 0) || (column.fixed ? 160 : 80));
    const minimum = sizes.reduce((sum, width) => sum + width, 0);
    const flexible = columns.map((column, index) => !column.fixed && column.width === undefined ? index : -1).filter(index => index !== -1);
    const fixed = columns.at(-1)?.fixed === "right";
    if (!flexible.length && columns.length > 1) flexible.push(0);

    return <section className="ju-list" aria-label={label} data-appearance={appearance} style={{
        maxHeight, maxWidth, "--ju-list-row-height": `${rowHeight}px`, "--ju-list-header-height": `${headerHeight}px`,
    } as CSSProperties}>
        <ListScrollArea label={label} tabIndex={viewportTabIndex ?? (rowNavigation ? -1 : 0)} onKeyDown={onViewportKeyDown}>
            <table className="ju-list-table" style={{ width: `max(100%, ${minimum}px)` }}
                role={rowNavigation ? "grid" : undefined} aria-describedby={rowNavigation?.describedBy}>
                <caption className="sr-only">{label}</caption>
                <colgroup>{columns.map((column, index) => <col key={column.key} style={{
                    width: flexible.includes(index)
                        ? `calc(${sizes[index]}px + max(0px, var(--ju-list-viewport-width, 0px) - ${minimum}px) / ${flexible.length})`
                        : sizes[index],
                }} />)}</colgroup>
                <thead><tr>{columns.map((column, index) => <th key={column.key} scope="col" title={column.title}
                    className={fixed && index === columns.length - 1 ? "ju-list-fixed" : undefined}
                    style={{ textAlign: column.align }}>{column.title}</th>)}</tr></thead>
                <tbody>{rows.map((row, rowIndex) => {
                    const key = typeof rowKey === "function" ? rowKey(row) : row[rowKey] as string | number;
                    const tone = appearance === "status" ? rowTone?.(row) ?? "neutral" : "neutral";
                    const background = appearance === "status" ? rowColors?.[tone] : undefined;
                    return <tr key={key} data-tone={tone} data-selected={key === selectedKey || undefined}
                        aria-selected={selectedKey !== undefined ? key === selectedKey : undefined}
                        style={background ? { "--ju-list-row": background } as CSSProperties : undefined}
                        tabIndex={rowNavigation ? (key === selectedKey ? 0 : -1) : undefined}
                        onKeyDown={rowNavigation ? event => rowNavigation.onKeyDown(event, rowIndex) : undefined}
                        onClickCapture={rowNavigation ? event => rowNavigation.onClickCapture?.(event, row) : undefined}
                        onClick={onRowClick || rowNavigation ? event => {
                            onRowClick?.(row);
                            if (rowNavigation) event.currentTarget.focus({ preventScroll: true });
                        } : undefined}
                        onDoubleClick={onRowDoubleClick ? () => onRowDoubleClick(row) : undefined}>
                        {columns.map((column, index) => {
                            const value = column.render ? column.render(row) : String(row[column.field ?? column.key as keyof T] ?? "");
                            const title = typeof value === "string" || typeof value === "number" ? String(value) : undefined;
                            return <td key={column.key} title={title} style={{ textAlign: column.align }}
                                className={fixed && index === columns.length - 1 ? "ju-list-fixed" : undefined}>
                                <div className="ju-list-cell-content">{value}</div>
                            </td>;
                        })}
                    </tr>;
                })}{!rows.length && <tr><td colSpan={columns.length} className="ju-list-empty">
                    {emptyMessage}
                </td></tr>}</tbody>
            </table>
        </ListScrollArea>
    </section>;
}
