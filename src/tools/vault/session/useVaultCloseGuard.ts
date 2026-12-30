import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  toolCloseCoordinator,
  type ToolCloseReason,
} from "../../../sdk/windows/tool-close";
import { isDesktop } from "../../../sdk/windows/host";
import { sensitiveClipboard } from "../../../sdk/protected-documents";
import { documents, onSessionClosed } from "./documents";

interface CloseOptions {
  busy: boolean;
  opened: boolean;
  editing: boolean;
  clipboard?: string;
  reset: () => void;
  closeBook: () => Promise<void>;
  save: () => Promise<void>;
  discard: () => Promise<void>;
  report: (error: unknown) => void;
}

export function useVaultCloseGuard(options: CloseOptions) {
  const [confirming, setConfirming] = useState(false);
  const pending = useRef<((ok: boolean) => void) | null>(null);
  const closing = useRef(false);
  const settle = useCallback((ok: boolean) => {
    pending.current?.(ok);
    pending.current = null;
    setConfirming(false);
  }, []);
  const invalidated = useEffectEvent(() => {
    options.reset();
    settle(true);
  });
  useEffect(() => {
    const stop = onSessionClosed(() => invalidated());
    return () => {
      stop();
      pending.current?.(false);
      pending.current = null;
    };
  }, []);

  async function finish(action?: () => Promise<void>) {
    if (closing.current) return false;
    closing.current = true;
    try {
      await action?.();
      if (options.opened) await options.closeBook();
      else {
        if (isDesktop()) await documents.resetFailures();
        if (options.clipboard)
          await sensitiveClipboard.clear(options.clipboard);
        options.reset();
      }
      settle(true);
      return true;
    } catch (error) {
      settle(false);
      options.report(error);
      return false;
    } finally {
      closing.current = false;
    }
  }
  const prepare = useEffectEvent(async (reason: ToolCloseReason) => {
    if (
      options.busy ||
      pending.current ||
      closing.current ||
      document.querySelector('[role="dialog"] [aria-busy="true"]') ||
      (reason === "evict" && options.opened)
    )
      return false;
    if (!options.editing) return finish();
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setConfirming(true);
    });
  });
  useEffect(
    () => toolCloseCoordinator.register("vault", (reason) => prepare(reason)),
    [],
  );
  return {
    confirming,
    cancel: () => settle(false),
    save: async () => {
      await finish(options.save);
    },
    discard: async () => {
      await finish(options.discard);
    },
  };
}
