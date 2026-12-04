/** Delay blur dismissal long enough to distinguish a tray click from other focus changes. */
export function createLauncherBlurGuard({ dismiss, now = Date.now, schedule = globalThis.setTimeout, cancel = globalThis.clearTimeout }) {
    let timer;
    let suppressUntil = 0;
    const clear = () => {
        if (timer !== undefined) cancel(timer);
        timer = undefined;
    };
    return {
        blur() {
            clear();
            if (now() < suppressUntil) return;
            timer = schedule(() => {
                timer = undefined;
                if (now() >= suppressUntil) dismiss();
            }, 350);
        },
        trayClick() {
            suppressUntil = now() + 500;
            clear();
        },
        focus: clear,
        dispose: clear,
    };
}
