import type { CSSProperties, KeyboardEvent, KeyboardEventHandler, MouseEvent, ReactNode } from "react";
import { JuScrollArea } from "./JuScrollArea";
import { JuCheckbox } from "./JuCheckbox";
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
    selection?: {
        keys: ReadonlySet<string | number>;
        onChange: (keys: Set<string | number>) => void;
        label: (row: T) => string;
        /** All filtered rows when the caller paginates the visible rows. */
        scope?: readonly T[];
        disabled?: boolean;
    };
    onViewportKeyDown?: KeyboardEventHandler<HTMLDivElement>;
    rowNavigation?: {
        describedBy: string;
        onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>, index: number) => void;
        onClickCapture?: (event: MouseEvent<HTMLTableRowElement>, row: T) => void;
    };
    onRowClick?: (row: T) => void;
    onRowDoubleClick?: (row: T) => void;
}

export function JuList<T>({
    label, rows, rowKey, columns, emptyMessage = "暂无数据", appearance = "striped", rowTone, rowColors,
    maxHeight, maxWidth, rowHeight = 42, headerHeight = 36, selectedKey, onViewportKeyDown,
    rowNavigation, onRowClick, onRowDoubleClick, selection,
}: JuListProps<T>) {
    const sizes = columns.map(column => Math.max(column.width ?? 0, column.minWidth ?? 0) || (column.fixed ? 160 : 80));
    const selectionWidth = selection ? 46 : 0;
    const minimum = sizes.reduce((sum, width) => sum + width, selectionWidth);
    const keyOf = (row: T) => typeof rowKey === "function" ? rowKey(row) : row[rowKey] as string | number;
    const scope = selection?.scope ?? rows;
    const count = selection ? scope.reduce((sum, row) => sum + Number(selection.keys.has(keyOf(row))), 0) : 0;
    function toggle(targets: readonly T[], checked: boolean) {
        if (!selection || selection.disabled) return;
        const next = new Set(selection.keys);
        for (const row of targets) {
            if (checked) next.add(keyOf(row));
            else next.delete(keyOf(row));
        }
        selection.onChange(next);
    }
    const flexible = columns.map((column, index) => !column.fixed && column.width === undefined ? index : -1).filter(index => index !== -1);
    const fixed = columns.at(-1)?.fixed === "right";
    if (!flexible.length && columns.length > 1) flexible.push(0);

    return <section className="ju-list" aria-label={label} data-appearance={appearance} style={{
        maxHeight, maxWidth, "--ju-list-row-height": `${rowHeight}px`, "--ju-list-header-height": `${headerHeight}px`,
    } as CSSProperties}>
        <JuScrollArea label={`${label}滚动区域`} tabIndex={-1} onKeyDown={onViewportKeyDown}>
            <table className="ju-list-table" style={{ width: `max(100%, ${minimum}px)` }}
                role={rowNavigation ? "grid" : undefined} aria-describedby={rowNavigation?.describedBy}>
                <caption className="sr-only">{label}</caption>
                <colgroup>{selection && <col style={{ width: selectionWidth }} />}{columns.map((column, index) => <col key={column.key} style={{
                    width: flexible.includes(index)
                        ? `calc(${sizes[index]}px + max(0px, var(--ju-viewport-width, 0px) - ${minimum}px) / ${flexible.length})`
                        : sizes[index],
                }} />)}</colgroup>
                <thead><tr>{selection && <th scope="col">
                    <JuCheckbox ariaLabel="全选当前筛选结果" disabled={selection.disabled || !scope.length}
                        checked={!count ? false : count === scope.length ? true : "indeterminate"}
                        onCheckedChange={checked => toggle(scope, checked)} />
                </th>}{columns.map((column, index) => <th key={column.key} scope="col" title={column.title}
                    className={fixed && index === columns.length - 1 ? "ju-list-fixed" : undefined}
                    style={{ textAlign: column.align }}>{column.title}</th>)}</tr></thead>
                <tbody>{rows.map((row, rowIndex) => {
                    const key = keyOf(row);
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
                        {selection && <td onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
                            <JuCheckbox ariaLabel={selection.label(row)} checked={selection.keys.has(key)}
                                disabled={selection.disabled} onCheckedChange={checked => toggle([row], checked)} />
                        </td>}
                        {columns.map((column, index) => {
                            const value = column.render ? column.render(row) : String(row[column.field ?? column.key as keyof T] ?? "");
                            const title = typeof value === "string" || typeof value === "number" ? String(value) : undefined;
                            return <td key={column.key} title={title} style={{ textAlign: column.align }}
                                className={fixed && index === columns.length - 1 ? "ju-list-fixed" : undefined}>
                                <div className="ju-list-cell-content">{value}</div>
                            </td>;
                        })}
                    </tr>;
                })}{!rows.length && <tr><td colSpan={columns.length + Number(Boolean(selection))} className="ju-list-empty">
                    {emptyMessage}
                </td></tr>}</tbody>
            </table>
        </JuScrollArea>
    </section>;
}
