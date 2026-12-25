import { forwardRef, type ComponentPropsWithoutRef } from "react";

export const JuText = forwardRef<HTMLSpanElement, ComponentPropsWithoutRef<"span">>(
    function JuText(props, ref) {
        return <span {...props} ref={ref} />;
    },
);
