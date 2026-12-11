import type { ReactNode } from "react";
import { reconcileToolOrder } from "./tool-order";
import { builtins } from "./builtins";

/** Built-in tool presentation metadata, in the default launcher order. */
export interface ToolDefinition {
    id: string;
    title: string;
    defaultKey: string;
    icon: ReactNode;
    iconClass: string;
}

export const toolCatalog: readonly ToolDefinition[] = builtins.map(tool => ({
    id: tool.id, order: tool.order, title: tool.title, defaultKey: tool.defaultKey,
    icon: <img src={tool.icon} width={23} height={23} alt="" />, iconClass: tool.iconClass ?? `tool-${tool.id}`,
})).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

/** Unknown IDs are ignored for display, so temporarily absent tools remain in saved settings. */
export function orderedTools(order: readonly string[]): ToolDefinition[] {
    return reconcileToolOrder(toolCatalog, order);
}
