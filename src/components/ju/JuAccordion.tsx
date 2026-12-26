import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import "./JuAccordion.css";

export function JuAccordion({ heading, open, onOpenChange, children, action }: {
    heading: ReactNode; open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode; action?: ReactNode;
}) {
    const id = useId();
    return <section className="ju-accordion">
        <div className="ju-accordion-heading">
            <button type="button" aria-expanded={open} aria-controls={id} className="ju-accordion-trigger"
                onClick={() => onOpenChange(!open)}>
                {heading}<ChevronDown aria-hidden className="ju-icon" />
            </button>
            {action}
        </div>
        <div id={id} hidden={!open}>{open && children}</div>
    </section>;
}
