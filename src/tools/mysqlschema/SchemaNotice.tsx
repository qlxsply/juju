import { useId } from "react";
import { JuMessageIcon, type ValidationLevel } from "../../components/ju";

export function SchemaNotice({ text, level = "info" }: { text: string; level?: ValidationLevel }) {
    const id = useId();
    return <span className="mysql-notice">
        <span className="sr-only" role={level === "error" ? "alert" : "status"}>{text}</span>
        <JuMessageIcon fieldId={id} messages={[{ level, text }]} />
    </span>;
}
