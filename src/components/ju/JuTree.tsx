import { JuActionIcon } from "./JuActionIcon";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { JuContextMenu, type JuMenuAction } from "./JuContextMenu";
import { JuIconButton } from "./JuIconButton";
import "./JuExplorer.css";

export interface JuTreeNode {
    id: string;
    label: string;
    icon: ReactNode;
    expandedIcon?: ReactNode;
    suffix?: ReactNode;
    children?: JuTreeNode[];
    actions?: JuMenuAction[];
    onSelect: () => void;
}

function expandParents(nodes: JuTreeNode[], selected: string, collapsed: Set<string>): boolean {
    return nodes.some(node => {
        if (node.id === selected) return true;
        if (!node.children || !expandParents(node.children, selected, collapsed)) return false;
        collapsed.delete(node.id);
        return true;
    });
}

export function JuTree({ label, nodes, selected, disabled, selectOnNavigate }: {
    label: string; nodes: JuTreeNode[]; selected?: string; disabled?: boolean;
    selectOnNavigate?: boolean;
}) {
    const [collapsed, setCollapsed] = useState(new Set<string>());
    const [focused, setFocused] = useState<string>();
    const [lastSelection, setLastSelection] = useState(selected);
    const treeRef = useRef<HTMLDivElement>(null);
    if (selected !== lastSelection) {
        setLastSelection(selected);
        setFocused(selected);
        if (selected && collapsed.size) {
            const next = new Set(collapsed);
            expandParents(nodes, selected, next);
            setCollapsed(next);
        }
    }
    useLayoutEffect(() => {
        treeRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [selected]);
    const rows: { node: JuTreeNode; level: number; parent: number; expanded?: boolean }[] = [];
    function visit(items: JuTreeNode[], level: number, parent: number) {
        for (const node of items) {
            const expanded = node.children?.length ? !collapsed.has(node.id) : undefined;
            const index = rows.push({ node, level, parent, expanded }) - 1;
            if (expanded) visit(node.children!, level + 1, index);
        }
    }
    visit(nodes, 1, -1);
    const stop = rows.find(row => row.node.id === focused) ?? rows.find(row => row.node.id === selected) ?? rows[0];
    function toggle(id: string) {
        const next = new Set(collapsed);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setCollapsed(next);
    }
    return <div role="tree" aria-label={label} className="ju-tree" ref={treeRef}>
        {rows.map(({ node, level, parent, expanded }, index) => {
            const { id, actions = [] } = node;
            const quick = actions[0];
            return <JuContextMenu key={id} actions={actions} disabled={disabled}>
                <div role="treeitem" aria-level={level} aria-selected={id === selected} aria-expanded={expanded}
                    aria-label={node.label} tabIndex={stop.node === node ? 0 : -1}
                    className="ju-tree-row" style={{ paddingInlineStart: `calc(var(--space-1) + ${level - 1} * var(--space-4))` }}
                    onFocus={() => setFocused(id)}
                    onContextMenu={event => {
                        event.stopPropagation();
                        event.currentTarget.focus({ preventScroll: true });
                    }}
                    onClick={event => {
                        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) || event.target.closest("button")) return;
                        event.currentTarget.focus({ preventScroll: true });
                        if (event.target.closest(".ju-tree-arrow") && expanded !== undefined) toggle(id);
                        else if (!disabled) node.onSelect();
                    }}
                    onKeyDown={event => {
                        if (event.target !== event.currentTarget) return;
                        let next = index;
                        switch (event.key) {
                            case "ArrowDown": next++; break;
                            case "ArrowUp": next--; break;
                            case "Home": next = 0; break;
                            case "End": next = rows.length - 1; break;
                            case "ArrowRight":
                                if (expanded) next++;
                                else if (expanded === false) toggle(id);
                                break;
                            case "ArrowLeft":
                                if (expanded) toggle(id);
                                else next = parent;
                                break;
                            case "Enter": case " ": if (!disabled) node.onSelect(); break;
                            default: return;
                        }
                        event.preventDefault();
                        if (next !== index && rows[next]) {
                            const tree = event.currentTarget.parentElement!;
                            tree.querySelectorAll<HTMLElement>('[role="treeitem"]')[next]?.focus();
                            if (selectOnNavigate && !disabled && !rows[next].node.children) rows[next].node.onSelect();
                        }
                    }}>
                    <span className="ju-tree-arrow">{expanded ? <ChevronDown /> : expanded === false && <ChevronRight />}</span>
                    {expanded && node.expandedIcon ? node.expandedIcon : node.icon}
                    <span className="ju-tree-name" title={node.label}>{node.label}</span>
                    {node.suffix}
                    {quick && <span className="ju-tree-actions">
                        {quick.icon && <JuIconButton size="compact" tabIndex={-1} label={quick.label} title={quick.label}
                            disabled={disabled || quick.disabled} onClick={quick.onClick}>{quick.icon}</JuIconButton>}
                        <JuContextMenu actions={actions} trigger="click" disabled={disabled}>
                            <JuIconButton size="compact" tabIndex={-1} label={`更多操作：${node.label}`} title="更多操作"><JuActionIcon name="more" /></JuIconButton>
                        </JuContextMenu>
                    </span>}
                </div>
            </JuContextMenu>;
        })}
    </div>;
}
