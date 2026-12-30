import { X } from "lucide-react";
import type { MouseEventHandler } from "react";
import { JuIconButton } from "./JuIconButton";
import "./JuFieldClearButton.css";

export function JuFieldClearButton({ label, onClick }: {
    label: string;
    onClick: MouseEventHandler<HTMLButtonElement>;
}) {
    return (
        <JuIconButton data-field-clear label={label} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
            <X className="ju-icon-sm" aria-hidden="true" />
        </JuIconButton>
    );
}
