import { GripVertical } from "lucide-react";
import type { ComponentProps } from "react";
import { JuIconButton } from "./JuIconButton";
import "./JuDragHandle.css";

type JuDragHandleProps = Omit<ComponentProps<typeof JuIconButton>, "children" | "variant" | "type">;

export function JuDragHandle({ title = "拖动排序", ...props }: JuDragHandleProps) {
    return <JuIconButton {...props} title={title} data-drag-handle>
        <GripVertical aria-hidden="true" />
    </JuIconButton>;
}
