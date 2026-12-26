import { clsx } from "clsx";
import orderStyles from "./ToolOrderSettings.module.css";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { GripVertical } from "lucide-react";
import { orderedTools } from "../../tools/catalog";
import { captureDrag } from "../../sdk/operation";
import { updateToolOrder } from "../../tools/tool-order";
import { JuSwitch } from "../ju";

export function ToolOrderSettings({ order, enabled, onChange, onToggle }: {
    order: string[];
    enabled: Record<string, boolean>;
    onChange: (order: string[]) => Promise<boolean>;
    onToggle: (id: string, enabled: boolean) => Promise<void>;
}) {
    const [pending, setPending] = useState(false);
    const [target, setTarget] = useState<{ id: string; after: boolean } | null>(null);
    const drag = useRef<{ id: string; pointerId: number; target: { id: string; after: boolean } | null } | null>(null);
    const rows = orderedTools(order);

    const move = async (id: string, destination: number) => {
        if (pending) return;
        const ids = rows.map((tool) => tool.id);
        const from = ids.indexOf(id);
        if (from < 0 || destination < 0 || destination >= ids.length || from === destination) return;
        ids.splice(destination, 0, ...ids.splice(from, 1));
        setPending(true);
        try { await onChange(updateToolOrder(order, ids)); }
        finally { setPending(false); }
    };
    const pointerDown = (event: PointerEvent<HTMLButtonElement>, id: string) => {
        if (pending || event.button !== 0) return;
        captureDrag(event.currentTarget, event.pointerId, () => { drag.current = null; setTarget(null); });
        drag.current = { id, pointerId: event.pointerId, target: null };
    };
    const pointerMove = (event: PointerEvent<HTMLButtonElement>) => {
        const state = drag.current;
        if (!state || state.pointerId !== event.pointerId) return;
        const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-tool-order-id]");
        const id = row?.dataset.toolOrderId;
        if (!row || !id || id === state.id) state.target = null;
        else {
            const bounds = row.getBoundingClientRect();
            state.target = { id, after: event.clientY >= bounds.top + bounds.height / 2 };
        }
        setTarget(state.target);
    };
    const pointerUp = (event: PointerEvent<HTMLButtonElement>) => {
        const state = drag.current;
        if (!state || state.pointerId !== event.pointerId) return;
        drag.current = null;
        setTarget(null);
        if (!state.target) return;
        const remaining = rows.filter((tool) => tool.id !== state.id);
        const index = remaining.findIndex((tool) => tool.id === state.target?.id);
        if (index >= 0) void move(state.id, index + (state.target.after ? 1 : 0));
    };
    const keyDown = (event: KeyboardEvent<HTMLButtonElement>, id: string, index: number) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        void move(id, index + (event.key === "ArrowUp" ? -1 : 1));
    };
    return <div className={orderStyles.list} aria-label="工具显示顺序">
        {rows.map((tool, index) => <div key={tool.id} data-tool-order-id={tool.id}
            className={clsx(orderStyles.row, target?.id === tool.id && (target.after ? orderStyles.dropAfter : orderStyles.dropBefore))}>
            <span className={clsx(orderStyles.icon, tool.iconClass)} aria-hidden="true">{tool.icon}</span>
            <span className={orderStyles.name}>{tool.title}</span>
            <JuSwitch ariaLabel={`启用 ${tool.title}`} checked={enabled[tool.id] !== false} disabled={pending}
                onCheckedChange={(value) => {
                    setPending(true);
                    void onToggle(tool.id, value).finally(() => setPending(false));
                }} />
            <button type="button" className={orderStyles.handle} disabled={pending}
                aria-label={`调整 ${tool.title} 的顺序，使用上下方向键或拖动`}
                onKeyDown={(event) => keyDown(event, tool.id, index)}
                onPointerDown={(event) => pointerDown(event, tool.id)}
                onPointerMove={pointerMove}
                onPointerUp={pointerUp}
                onPointerCancel={() => { drag.current = null; setTarget(null); }}>
                <GripVertical className="ju-icon" aria-hidden="true" />
            </button>
        </div>)}
    </div>;
}
