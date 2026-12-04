/** Per-WebView prerequisites which may complete before or after the parent effect. */
export class WindowReadiness {
    private ready = new Map<string, symbol>();
    private listeners = new Set<() => void>();

    mark(name: string): () => void {
        const token = Symbol(name);
        this.ready.set(name, token);
        this.listeners.forEach((listener) => listener());
        return () => {
            if (this.ready.get(name) === token) this.ready.delete(name);
        };
    }

    has(name: string): boolean {
        return this.ready.has(name);
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }
}

export const windowReadiness = new WindowReadiness();
