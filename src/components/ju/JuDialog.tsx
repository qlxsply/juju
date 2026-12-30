import "./JuDialog.css";
import { useRef, useState, type ReactNode } from "react";
import { LayerContainer } from "../ui/layer-container";
import { JuScrollArea } from "./JuScrollArea";
import {
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogOverlay,
    DialogPortal,
    DialogRoot,
    DialogTitle,
    DialogTrigger,
} from "../ui/dialog";

interface JuDialogProps {
    title: string;
    titleAccessory?: ReactNode;
    description?: string;
    trigger?: ReactNode;
    children?: ReactNode;
    footer?: ReactNode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    className?: string;
}

function JuDialogLayer({ children, trigger, className, description }: Pick<JuDialogProps, "children" | "trigger" | "className" | "description">) {
    const opener = useRef<HTMLElement | null>(null);
    const [container, setContainer] = useState<HTMLDivElement | null>(null);
    return (
        <div className="ju-dialog-layer">
            <DialogOverlay className="ju-dialog-overlay" />
            <DialogContent data-juju-layer="dialog" className={`ju-dialog-content${className ? ` ${className}` : ""}`}
                onOpenAutoFocus={() => {
                    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                }}
                onCloseAutoFocus={() => {
                    if (!trigger && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
                }}
                {...(!description ? { "aria-describedby": undefined } : {})}>
                <LayerContainer.Provider value={container}>{children}</LayerContainer.Provider>
                <div className="ju-dialog-portals" ref={setContainer} />
            </DialogContent>
        </div>
    );
}

export function JuDialog({
    title,
    titleAccessory,
    description,
    trigger,
    children,
    footer,
    open,
    onOpenChange,
    className,
}: JuDialogProps) {
    return (
        <DialogRoot open={open} onOpenChange={onOpenChange}>
            {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
            <DialogPortal>
                <JuDialogLayer trigger={trigger} description={description} className={className}>
                    <div className="ju-dialog-heading">
                        <div className="ju-dialog-title-row">
                            <DialogTitle className="ju-dialog-title">
                                {title}
                            </DialogTitle>
                            {titleAccessory}
                        </div>
                    </div>
                    {(description || children) && (
                        <JuScrollArea label={`${title}内容`} tabIndex={-1}>
                            {description && <DialogDescription className="ju-dialog-description">{description}</DialogDescription>}
                            {children && <div className="ju-dialog-body">{children}</div>}
                        </JuScrollArea>
                    )}
                    {footer && <div className="ju-dialog-footer">{footer}</div>}
                </JuDialogLayer>
            </DialogPortal>
        </DialogRoot>
    );
}

export function JuDialogClose({ children }: { children: ReactNode }) {
    return <DialogClose asChild>{children}</DialogClose>;
}
