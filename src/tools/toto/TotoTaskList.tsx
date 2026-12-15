import { useId, type KeyboardEvent } from "react";
import type { TotoItem } from "./model";
import { JuList, JuOverflowText, JuRelativeTime, JuText, type JuListColumn } from "../../components/ju";
import { totoPlanLevel } from "./toto-plan-time";

function localPlanInstant(value: string | null): number | null {
    if (!value || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
    const result = new Date(value.replace(" ", "T")).getTime();
    return Number.isFinite(result) ? result : null;
}

/** Toto's task list has row navigation, rather than a focusable table container. */
export function TotoTaskList({ items, selectedId, onSelect, onOpen }: {
    items: TotoItem[];
    selectedId: string | null;
    onSelect: (item: TotoItem) => void;
    onOpen: (item: TotoItem) => void;
}) {
    const instructionsId = useId();
    const activeId = items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id;

    const onRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, index: number) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const textControls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(".ju-overflow-text[role='button'], .ju-relative-time"));
        if (event.target instanceof HTMLElement && textControls.includes(event.target)) {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                const current = textControls.indexOf(event.target);
                const next = (current + (event.key === "ArrowRight" ? 1 : -1) + textControls.length) % textControls.length;
                textControls[next].focus({ preventScroll: true });
            } else if (event.key === "Escape") {
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
            }
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            onOpen(items[index]);
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const time = event.currentTarget.querySelector<HTMLElement>(".ju-relative-time");
            time?.focus({ preventScroll: true });
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            const container = event.currentTarget.closest<HTMLElement>(".ju-scroll-viewport");
            const row = container?.querySelector<HTMLTableSectionElement>("tbody")?.rows[next];
            onSelect(items[next]);
            row?.focus({ preventScroll: true });
            if (!container || !row) return;
            const top = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
            const headerHeight = container.querySelector("thead")?.getBoundingClientRect().height ?? 0;
            if (top < container.scrollTop + headerHeight) container.scrollTop = top - headerHeight;
            else if (top + row.offsetHeight > container.scrollTop + container.clientHeight) container.scrollTop = top + row.offsetHeight - container.clientHeight;
        }
    };

    const columns: JuListColumn<TotoItem>[] = [
        { key: "content", title: "事项内容", minWidth: 235, render: item => <JuOverflowText text={item.content} tabIndex={-1} /> },
        { key: "planned_at", title: "计划时间", width: 160, render: item =>
            <JuRelativeTime target={localPlanInstant(item.planned_at)} original={item.planned_at} getLevel={totoPlanLevel}
                resetKey={items} targetLabel="计划时间" tabIndex={-1} /> },
        { key: "reminder_at", title: "提醒时间", width: 160, render: item => item.reminder_at ?? "—" },
        { key: "reminder_status", title: "提醒状态", width: 85, render: item =>
            <JuText className={`toto-status status-${item.reminder_status === "已提醒" ? "reminded" : item.reminder_status === "未提醒" ? "pending" : "none"}`}>
                {item.reminder_status}
            </JuText> },
        { key: "created_at", title: "创建时间", width: 160 },
        { key: "notes", title: "备注", minWidth: 100, render: item => <JuOverflowText text={item.notes || "—"} tabIndex={-1} /> },
    ];

    return <div className="toto-task-list">
        <JuText id={instructionsId} className="sr-only">使用上下方向键选择事项，回车查看完整详情。左右方向键查看计划时间，按 Escape 返回事项。</JuText>
        <JuList label="ToTo 进行中事项" rows={items} rowKey="id" columns={columns}
            selectedKey={activeId ?? null} maxHeight="100%" headerHeight={42} appearance="status"
            emptyMessage="暂无进行中事项，按 Alt+A 新增。" onRowClick={onSelect} onRowDoubleClick={onOpen}
            rowNavigation={{
                describedBy: instructionsId,
                onKeyDown: onRowKeyDown,
                onClickCapture: (event, item) => {
                    if (event.target instanceof Element && event.target.closest(".ju-overflow-text[role='button']")) onSelect(item);
                },
            }} />
    </div>;
}
