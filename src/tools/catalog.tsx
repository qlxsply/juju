import type { ReactNode } from "react";
import { reconcileToolOrder } from "./tool-order";
import { launcherTools } from "./metadata";

export interface ToolDefinition {
    id: string;
    title: string;
    defaultKey: string;
    icon: ReactNode;
    iconClass: string;
}

export const toolCatalog: readonly ToolDefinition[] = launcherTools.map(tool => ({
    id: tool.id, title: tool.title, defaultKey: tool.defaultKey,
    icon: <img src={tool.icon} width={24} height={24} alt="" />, iconClass: tool.iconClass ?? `tool-${tool.id}`,
}));

export function orderedTools(order: readonly string[]): ToolDefinition[] {
    return reconcileToolOrder(toolCatalog, order);
}
