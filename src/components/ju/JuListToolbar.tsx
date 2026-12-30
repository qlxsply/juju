import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown } from "lucide-react";
import { JuButton } from "./JuButton";
import "./JuList.css";
import { LayerPortal } from "../ui/layer-portal";

export interface JuListToolbarAction {
    key: string;
    label: string;
    icon?: ReactNode;
    variant?: "primary" | "secondary" | "outline" | "ghost" | "destructive";
    disabled?: boolean;
    onClick: () => void;
}

function JuListToolbarActions({ actions }: { actions: readonly JuListToolbarAction[] }) {
    const areaRef = useRef<HTMLDivElement>(null);
    const measureRef = useRef<HTMLDivElement>(null);
    const [visibleCount, setVisibleCount] = useState(actions.length);

    useLayoutEffect(() => {
        const area = areaRef.current;
        const measure = measureRef.current;
        if (!area || !measure) return;

        const sync = () => {
            const available = area.getBoundingClientRect().width;
            const gap = Number.parseFloat(getComputedStyle(measure).columnGap) || 0;
            const widths = Array.from(measure.children, element => element.getBoundingClientRect().width);
            const moreWidth = widths.pop() ?? 0;
            const allWidth = widths.reduce((total, width) => total + width, 0) + gap * (widths.length - 1);
            if (allWidth <= available) {
                setVisibleCount(widths.length);
                return;
            }

            let used = moreWidth;
            let count = 0;
            for (const width of widths) {
                used += gap + width;
                if (used > available) break;
                count++;
            }
            setVisibleCount(count);
        };

        const observer = new ResizeObserver(sync);
        observer.observe(area);
        observer.observe(measure);
        sync();
        return () => observer.disconnect();
    }, [actions]);

    const overflow = actions.slice(visibleCount);
    const moreLabel = <>更多 <ChevronDown className="ju-icon-sm" aria-hidden="true" /></>;

    return <div className="ju-list-action-area" ref={areaRef}>
        <div className="ju-list-buttons">
            {actions.slice(0, visibleCount).map(action =>
                <JuButton key={action.key} variant={action.variant ?? "outline"} disabled={action.disabled}
                    onClick={action.onClick}>{action.icon}{action.label}</JuButton>)}
            {overflow.length > 0 && <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                    <JuButton variant="outline" aria-label="更多操作">{moreLabel}</JuButton>
                </DropdownMenu.Trigger>
                <LayerPortal portal={DropdownMenu.Portal}>
                    <DropdownMenu.Content data-juju-layer="popup" className="ju-list-menu ju-list-toolbar-menu" align="start" sideOffset={4}>
                        {overflow.map(action => <DropdownMenu.Item className="ju-list-menu-item" key={action.key}
                            data-tone={action.variant === "destructive" ? "danger" : undefined} disabled={action.disabled}
                            onSelect={action.onClick}>{action.icon}{action.label}</DropdownMenu.Item>)}
                    </DropdownMenu.Content>
                </LayerPortal>
            </DropdownMenu.Root>}
        </div>
        <div className="ju-list-action-measure" inert aria-hidden="true">
            <div className="ju-list-buttons" ref={measureRef}>
                {actions.map(action => <JuButton key={action.key} variant={action.variant ?? "outline"}
                    disabled={action.disabled}>{action.icon}{action.label}</JuButton>)}
                <JuButton variant="outline">{moreLabel}</JuButton>
            </div>
        </div>
    </div>;
}

export function JuListToolbar({ actions = [], filters }: {
    actions?: readonly JuListToolbarAction[];
    filters?: ReactNode;
}) {
    if (!actions.length && !filters) return null;

    return <div className="ju-list-toolbar">
        {actions.length > 0 && <JuListToolbarActions actions={actions} />}
        {filters && <div className="ju-list-filter">{filters}</div>}
    </div>;
}
