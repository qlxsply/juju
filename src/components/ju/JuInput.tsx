import "./JuInput.css";
import { useId, type InputHTMLAttributes } from "react";
import { InputPrimitive } from "../ui/input";
import { JuMessageIcon } from "./JuMessageIcon";
import { JuFieldClearButton } from "./JuFieldClearButton";
import { validationMessages } from "./validation";

interface JuInputProps extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "className" | "style"
> {
    label: string;
    onClear?: () => void;
    onCancelEdit?: (initial: string) => void;
    labelHidden?: boolean;
    hint?: string;
    warning?: string;
    error?: string;
    success?: string;
    externalMessageIcon?: boolean;
}

export function JuInput({
    label,
    onClear,
    labelHidden = false,
    hint,
    warning,
    error,
    success,
    externalMessageIcon = false,
    id,
    ...props
}: JuInputProps) {
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const messages = validationMessages({ error, warning, info: hint, success });
    const describedBy = [props["aria-describedby"], messages.length ? `${inputId}-validation` : null].filter(Boolean).join(" ") || undefined;
    const isReadOnly = props.readOnly && !props.disabled;

    return (
        <div className="ju-field">
            <div className="ju-field-heading">
                <label htmlFor={inputId} className={`ju-field-label${labelHidden ? " sr-only" : ""}`}>{label}</label>
                {!externalMessageIcon && <JuMessageIcon fieldId={inputId} messages={messages} hiddenLabel={labelHidden} />}
                {isReadOnly && !labelHidden && <span className="ju-field-readonly-label" aria-hidden="true">只读</span>}
            </div>
            <InputPrimitive
                {...props}
                aria-label={label}
                aria-describedby={describedBy}
                aria-invalid={error ? true : props["aria-invalid"]}
                className={isReadOnly ? "ju-input ju-field-readonly-control" : "ju-input"}
                id={inputId}
            />
            {onClear && !props.disabled && !props.readOnly && (
                <JuFieldClearButton label={`清空${label}`}
                    onClick={(event) => {
                        event.currentTarget.parentElement?.querySelector("input")?.focus();
                        onClear();
                    }} />
            )}
        </div>
    );
}
