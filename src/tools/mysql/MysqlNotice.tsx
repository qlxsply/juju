import mysql from "./mysql.module.css";
import { useId } from "react";
import { JuMessageIcon, type ValidationLevel } from "../../components/ju";

export function MysqlNotice({ text, level = "info" }: { text: string; level?: ValidationLevel }) {
    const id = useId();
    return <span className={mysql.notice}>
        <span className="sr-only" role={level === "error" ? "alert" : "status"}>{text}</span>
        <JuMessageIcon fieldId={id} messages={[{ level, text }]} />
    </span>;
}
