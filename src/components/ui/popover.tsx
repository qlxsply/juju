import { Content } from "@radix-ui/react-popover";
import type { ComponentProps } from "react";

export function PopoverContent(props: ComponentProps<typeof Content>) {
    return <Content {...props} data-juju-layer="popup" />;
}

export {
    Anchor as PopoverAnchor,
    Arrow as PopoverArrow,
    Close as PopoverClose,
    Portal as PopoverPortal,
    Root as PopoverRoot,
    Trigger as PopoverTrigger,
} from "@radix-ui/react-popover";
