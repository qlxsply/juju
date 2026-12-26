import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { JuButton } from "./JuButton";
import "./JuList.css";
import { LayerPortal } from "../ui/layer-portal";

interface JuListAction {
    key: string;
    label: string;
    tone?: "normal" | "warning" | "danger";
    disabled?: boolean;
    onClick: () => void;
}

export function JuListRowActions({ actions, moreLabel = "更多操作" }: {
    actions: readonly JuListAction[];
    moreLabel?: string;
}) {
    if (!actions.length) return null;
    const visible = actions.length > 3 ? actions.slice(0, 2) : actions;
    const more = actions.slice(visible.length);

    return <div className="ju-list-row-actions" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        {visible.map(action => <JuButton key={action.key} size="compact" variant="ghost" data-tone={action.tone}
            disabled={action.disabled} onClick={action.onClick}>{action.label}</JuButton>)}
        {more.length > 0 && <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
                <JuButton variant="ghost" size="compact" aria-label={moreLabel} disabled={more.every(action => action.disabled)}>更多</JuButton>
            </DropdownMenu.Trigger>
            <LayerPortal portal={DropdownMenu.Portal}>
                <DropdownMenu.Content data-juju-layer="popup" className="ju-list-menu" align="end" sideOffset={4}>
                    {more.map(action => <DropdownMenu.Item className="ju-list-menu-item" key={action.key}
                        data-tone={action.tone} disabled={action.disabled}
                        onSelect={action.onClick}>{action.label}</DropdownMenu.Item>)}
                </DropdownMenu.Content>
            </LayerPortal>
        </DropdownMenu.Root>}
    </div>;
}
