import { Content, Portal } from "@radix-ui/react-popover";
import type { ComponentProps, ReactNode } from "react";
import { LayerPortal } from "./layer-portal";

export function PopoverPortal({ children }: { children: ReactNode }) {
    return <LayerPortal portal={Portal}>{children}</LayerPortal>;
}

export function PopoverContent(props: ComponentProps<typeof Content>) {
    return <Content {...props} data-juju-layer="popup" />;
}

export {
    Anchor as PopoverAnchor,
    Arrow as PopoverArrow,
    Close as PopoverClose,
    Root as PopoverRoot,
    Trigger as PopoverTrigger,
} from "@radix-ui/react-popover";
