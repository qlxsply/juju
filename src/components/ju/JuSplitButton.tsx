import "./JuSplitButton.css";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { JuButton } from "./JuButton";
import { JuContextMenu, type JuMenuAction } from "./JuContextMenu";
import { JuTooltip } from "./JuTooltip";

interface Props {
    label: string;
    icon?: ReactNode;
    primary: JuMenuAction;
    alternatives: readonly JuMenuAction[];
    disabled?: boolean;
    size?: "default" | "compact" | "large";
}

export function JuSplitButton({ label, icon, primary, alternatives, disabled, size }: Props) {
    return <span role="group" aria-label={label} className="ju-split-button">
        <JuTooltip side="bottom" content={[primary.label, primary.shortcut].filter(Boolean).join(" · ")}>
            <JuButton variant="outline" size={size} disabled={disabled || primary.disabled} onClick={primary.onClick}>
                {icon}{label}
            </JuButton>
        </JuTooltip>
        <JuContextMenu trigger="click" disabled={disabled} actions={[primary, ...alternatives]}>
            <JuButton variant="outline" size={size} aria-label={`更多${label}操作`} disabled={disabled}>
                <ChevronDown className="ju-icon-sm" aria-hidden />
            </JuButton>
        </JuContextMenu>
    </span>;
}
