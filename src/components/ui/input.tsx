import type { InputHTMLAttributes } from "react";
import { useDraftField } from "../../hooks/useDraftField";

export function InputPrimitive({ onCancelEdit, ...props }: InputHTMLAttributes<HTMLInputElement> & {
    onCancelEdit?: (initial: string) => void;
}) {
    const edit = useDraftField<HTMLInputElement>({ ...props, onCancelEdit });
    return <input {...props} {...edit} />;
}
