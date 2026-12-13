import { useId } from "react";
import { ValidationIndicator, type ValidationLevel } from "../../components/ju";

export function SchemaNotice({ text, level = "info" }: { text: string; level?: ValidationLevel }) {
    const id = useId();
    return <span className="mysql-notice">
        <span className="sr-only" role={level === "error" ? "alert" : "status"}>{text}</span>
        <ValidationIndicator fieldId={id} messages={[{ level, text }]} />
    </span>;
}
