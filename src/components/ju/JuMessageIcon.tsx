import "./JuMessageIcon.css";
import "./JuField.css";
import { useEffect, useState } from "react";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "../ui/popover";
import { validationPriority, type ValidationMessage } from "./validation";
import { messageIconDefinitions } from "./message-icon-definitions";
import { JuScrollArea } from "./JuScrollArea";

export function JuMessageIcon({ fieldId, messages, hiddenLabel = false }: {
    fieldId: string;
    messages: ValidationMessage[];
    hiddenLabel?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const level = validationPriority.find((item) => messages.some((message) => message.level === item));
    useEffect(() => {
        const handleOpen = (event: Event) => {
            if ((event as CustomEvent<string>).detail === fieldId) setOpen(true);
        };
        document.addEventListener("juju:show-validation", handleOpen);
        return () => document.removeEventListener("juju:show-validation", handleOpen);
    }, [fieldId]);
    if (!level) return null;
    const { icon: Icon, label } = messageIconDefinitions[level];
    return <>
        <span id={`${fieldId}-validation`} className="sr-only">{messages.map((message) => `${messageIconDefinitions[message.level].label}：${message.text}`).join("。")}</span>
        <PopoverRoot open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button type="button" className={`ju-message-icon is-${level}${hiddenLabel ? " is-hidden-label" : ""}`} aria-label={`查看${label}信息`} aria-describedby={`${fieldId}-validation`}>
                    <Icon size="1em" aria-hidden="true" />
                </button>
            </PopoverTrigger>
            <PopoverPortal>
                <PopoverContent className="ju-validation-popover" side="right" align="center" sideOffset={6} collisionPadding={8} onOpenAutoFocus={(event) => event.preventDefault()}>
                    <JuScrollArea label={`${label}信息`}>
                        {messages.length === 1 ? <p>{messages[0].text}</p> : <ul>{messages.map((message, index) => <li key={`${message.level}-${index}`}>{message.text}</li>)}</ul>}
                    </JuScrollArea>
                </PopoverContent>
            </PopoverPortal>
        </PopoverRoot>
    </>;
}
