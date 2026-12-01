import { ArrowLeftRight, Clock3, Database } from "lucide-react";
import type { ReactNode } from "react";
import jsonIcon from "../assets/icons/json/64x64.png";
import totoIcon from "../assets/icons/toto/64x64.png";
import designIcon from "../assets/icons/design/64x64.png";
import { reconcileToolOrder } from "./tool-order";

/** Built-in tool presentation metadata, in the default launcher order. */
export interface ToolDefinition {
    id: string;
    title: string;
    defaultKey: string;
    icon: ReactNode;
    iconClass: string;
}

export const toolCatalog: readonly ToolDefinition[] = [
    { id: "json", title: "JSON 格式化", defaultKey: "J", icon: <img src={jsonIcon} width={23} height={23} alt="" />, iconClass: "tool-json" },
    { id: "toto", title: "ToTo 日程", defaultKey: "T", icon: <img src={totoIcon} width={23} height={23} alt="" />, iconClass: "tool-toto" },
    { id: "echo", title: "EchoHttp", defaultKey: "E", icon: <ArrowLeftRight size={23} />, iconClass: "tool-echo" },
    { id: "kairos", title: "Kairos", defaultKey: "K", icon: <Clock3 size={23} />, iconClass: "tool-kairos" },
    { id: "mysqlschema", title: "MySQL Schema", defaultKey: "M", icon: <Database size={23} />, iconClass: "tool-mysql" },
    { id: "design-system", title: "设计系统工作台", defaultKey: "D", icon: <img src={designIcon} width={23} height={23} alt="" />, iconClass: "tool-design" },
];

/** Unknown IDs are ignored for display, so temporarily absent tools remain in saved settings. */
export function orderedTools(order: readonly string[]): ToolDefinition[] {
    return reconcileToolOrder(toolCatalog, order);
}
