import "./JuDialog.css";
import { useRef, type ReactNode } from "react";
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
    const opener = useRef<HTMLElement | null>(null);
    return (
        <DialogRoot open={open} onOpenChange={onOpenChange}>
            {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
            <DialogPortal>
                <DialogOverlay className="ju-dialog-overlay" />
                <DialogContent data-juju-layer="dialog" className={`ju-dialog-content${className ? ` ${className}` : ""}`}
                    onOpenAutoFocus={() => {
                        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                    }}
                    onCloseAutoFocus={() => {
                        if (!trigger && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
                    }}
                    {...(!description ? { "aria-describedby": undefined } : {})}>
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
                </DialogContent>
            </DialogPortal>
        </DialogRoot>
    );
}

export function JuDialogClose({ children }: { children: ReactNode }) {
    return <DialogClose asChild>{children}</DialogClose>;
}
