import "./JuToast.css";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

export function JuToast({ children }: { children: ReactNode }) {
    return createPortal(
        <div className="ju-toast" role="status" aria-live="polite">
            {children}
        </div>,
        document.body
    );
}
