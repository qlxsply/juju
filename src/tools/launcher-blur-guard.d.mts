export function createLauncherBlurGuard(options: {
    dismiss: () => void;
    now?: () => number;
    schedule?: (callback: () => void, delay: number) => ReturnType<typeof globalThis.setTimeout>;
    cancel?: (timer: ReturnType<typeof globalThis.setTimeout>) => void;
}): {
    blur(): void;
    trayClick(): void;
    focus(): void;
    dispose(): void;
};
