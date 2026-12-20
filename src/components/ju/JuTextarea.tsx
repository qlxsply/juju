import "./JuInput.css";
import { useId, type TextareaHTMLAttributes } from "react";
import { JuMessageIcon } from "./JuMessageIcon";
import { useDraftField } from "../../hooks/useDraftField";
import { validationMessages } from "./validation";

interface JuTextareaProps extends Omit<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "className" | "style"
> {
    label: string;
    onCancelEdit?: (initial: string) => void;
    hint?: string;
    warning?: string;
    error?: string;
    success?: string;
}

export function JuTextarea({
    label,
    hint,
    warning,
    error,
    success,
    onCancelEdit,
    id,
    ...props
}: JuTextareaProps) {
    const generatedId = useId();
    const edit = useDraftField<HTMLTextAreaElement>({ ...props, onCancelEdit });
    const fieldId = id ?? generatedId;
    const messages = validationMessages({ error, warning, info: hint, success });
    const describedBy = [props["aria-describedby"], messages.length ? `${fieldId}-validation` : null].filter(Boolean).join(" ") || undefined;
    const isReadOnly = props.readOnly && !props.disabled;

    return (
        <div className="ju-field">
            <div className="ju-field-heading">
                <label className="ju-field-label" htmlFor={fieldId}>{label}</label>
                <JuMessageIcon fieldId={fieldId} messages={messages} />
                {isReadOnly && <span className="ju-field-readonly-label" aria-hidden="true">只读</span>}
            </div>
            <textarea
                {...props}
                {...edit}
                aria-label={label}
                aria-describedby={describedBy}
                aria-invalid={error ? true : props["aria-invalid"]}
                className={isReadOnly ? "ju-textarea ju-field-readonly-control" : "ju-textarea"}
                id={fieldId}
            />
        </div>
    );
}
