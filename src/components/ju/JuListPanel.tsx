import type { ReactNode } from "react";
import "./JuList.css";

export function JuListPanel({ children, maxWidth }: {
    children: ReactNode;
    maxWidth?: number | string;
}) {
    return <div className="ju-list-panel" style={{ maxWidth }}>{children}</div>;
}
