import * as Context from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Fragment, type ReactElement, type ReactNode } from "react";
import "./JuExplorer.css";
import { LayerPortal } from "../ui/layer-portal";

export interface JuMenuAction {
    label: string;
    shortcut?: string;
    icon?: ReactNode;
    disabled?: boolean;
    danger?: boolean;
    separator?: boolean;
    onClick: () => void;
}

export function JuContextMenu({ actions, children, trigger = "context", disabled }: {
    actions: readonly JuMenuAction[];
    children: ReactElement;
    trigger?: "context" | "click";
    disabled?: boolean;
}) {
    const { Item, Separator } = trigger === "context" ? Context : Dropdown;
    const items = actions.map(action => <Fragment key={action.label}>
        {action.separator && <Separator className="ju-context-separator" />}
        <Item className="ju-context-item" data-danger={action.danger || undefined}
            disabled={action.disabled || disabled} onSelect={action.onClick}>
            {action.icon}<span className="ju-context-label">{action.label}</span>
            {action.shortcut && <kbd className="ju-context-shortcut">{action.shortcut}</kbd>}
        </Item>
    </Fragment>);
    if (!actions.length) return children;
    if (trigger === "click") return <Dropdown.Root modal={false}>
        <Dropdown.Trigger asChild disabled={disabled}>{children}</Dropdown.Trigger>
        <LayerPortal portal={Dropdown.Portal}>
            <Dropdown.Content data-juju-layer="popup" className="ju-context-menu" align="end" sideOffset={4} collisionPadding={6}>
                {items}
            </Dropdown.Content>
        </LayerPortal>
    </Dropdown.Root>;
    return <Context.Root modal={false}>
        <Context.Trigger asChild disabled={disabled}>{children}</Context.Trigger>
        <LayerPortal portal={Context.Portal}>
            <Context.Content data-juju-layer="popup" className="ju-context-menu" collisionPadding={6}>{items}</Context.Content>
        </LayerPortal>
    </Context.Root>;
}
