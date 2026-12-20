export type ToolCloseReason = "window" | "disable" | "exit";
export type ToolCloseGuard = (reason: ToolCloseReason) => boolean | Promise<boolean>;

/** Per-window close checks. A registered guard must explicitly allow the operation. */
export class ToolCloseCoordinator {
    private guards = new Map<string, ToolCloseGuard>();
    private listeners = new Set<() => void>();

    register(id: string, guard: ToolCloseGuard): () => void {
        this.guards.set(id, guard);
        this.listeners.forEach((listener) => listener());
        return () => {
            if (this.guards.get(id) === guard) this.guards.delete(id);
        };
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    async prepare(reason: ToolCloseReason): Promise<boolean> {
        for (const guard of this.guards.values()) {
            if (!await guard(reason)) return false;
        }
        return true;
    }

    hasGuards(): boolean {
        return this.guards.size > 0;
    }
}

export const toolCloseCoordinator = new ToolCloseCoordinator();
