import {
  useState,
  useCallback,
  useEffect,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  onProtectedEvent,
  type Receipt,
  type ClipEvent,
} from "../../../sdk/protected-documents";
import { selectionClipboard } from "./selection";
export const cleanupWarning = "剪贴板可能仍含敏感内容，请手动清除";

type Clip = Receipt & { field?: string };

export function useClipboard(
  active: boolean,
  ttl: number,
  notify: Dispatch<SetStateAction<string>>,
  refreshError: (e: unknown) => void,
) {
  const [clip, setClip] = useState<Clip>();
  const [now, tick] = useState(Date.now);

  const recordCopy = useCallback(
    (receipt: Receipt, field?: string) => {
      tick(receipt.deadline - receipt.remainingMs);
      setClip({ ...receipt, field });
      notify("");
    },
    [notify],
  );
  useEffect(() => {
    if (!clip?.field) return;
    const timer = setTimeout(() => {
      setClip((current) =>
        current === clip ? { ...clip, field: undefined } : current,
      );
    }, 1500);
    return () => clearTimeout(timer);
  }, [clip]);
  useEffect(
    () => selectionClipboard(ttl, recordCopy, refreshError),
    [ttl, recordCopy, refreshError],
  );

  useEffect(() => {
    const timer =
      active && clip ? setInterval(() => tick(Date.now()), 500) : undefined;
    return () => clearInterval(timer);
  }, [active, clip]);
  useEffect(() => {
    const stop = onProtectedEvent<ClipEvent>(
      "sensitive-clipboard:changed",
      (event) => {
        if (event.state === "cleanupFailed") {
          notify(cleanupWarning);
          return;
        }
        notify((current) => (current === cleanupWarning ? "" : current));
        setClip((old) =>
          old?.operation === event.operation ? undefined : old,
        );
      },
    );

    return stop;
  }, [notify]);
  return { clip, setClip, now, recordCopy };
}
