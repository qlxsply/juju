import type { ComponentType, ReactNode } from "react";
import { useLayerContainer } from "./layer-container";

export function LayerPortal({ portal: Portal, children }: {
    portal: ComponentType<{ container: HTMLElement; children: ReactNode }>;
    children: ReactNode;
}) {
    const container = useLayerContainer();
    return container && <Portal container={container}>{children}</Portal>;
}
