import { createContext, useContext } from "react";

export const LayerContainer = createContext<HTMLElement | null | undefined>(undefined);

export function useLayerContainer() {
    const container = useContext(LayerContainer);
    return container === undefined ? document.body : container;
}
