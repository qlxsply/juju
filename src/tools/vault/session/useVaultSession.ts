import { useCallback, useEffect, useRef, useState } from "react";
import { DocumentError } from "../../../sdk/protected-documents";
import { onAppEvent } from "../../../sdk/windows/host";
import { useWindowPhase } from "../../../sdk/windows/lifecycle";
import type { Entry, Opened } from "../domain/types";
import { defaults, policyOf } from "../model";
import { readPreferences } from "../preferences";
import { documents } from "./documents";

export function useVaultSession(report: (error: unknown) => void) {
  const active = useWindowPhase() === "active";
  const [doc, setDoc] = useState<Opened>();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [sorting, setSorting] = useState(false);
  const [settings, configure] = useState(defaults);
  const generation = useRef(0);
  const loading = useRef<Promise<Entry[]> | null>(null);
  const refresh = useCallback(async () => {
    const pending = documents.list();
    loading.current = pending;
    try {
      const list = await pending;
      if (loading.current === pending) setEntries(list);
    } finally {
      if (loading.current === pending) loading.current = null;
    }
  }, []);

  const resetSession = useCallback(() => {
    generation.current++;
    setDoc(undefined);
    void refresh().catch(report);
  }, [refresh, report]);

  async function latestEntry(item: Entry) {
    const pending = loading.current;
    const latest = pending
      ? (await pending).find((e) => e.id === item.id)
      : item;
    if (!latest?.header) throw Error("密码本已变更，请重新选择。");
    return latest;
  }

  async function reorder(next: Entry[]) {
    if (sorting) return;
    setSorting(true);
    setEntries(next);
    try {
      await documents.reorder(
        entries.map((e) => e.id),
        next.map((e) => e.id),
        policyOf(settings),
      );
    } catch (error) {
      setEntries(entries);
      await refresh().catch(report);
      throw error;
    } finally {
      setSorting(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    void refresh().catch(report);
    let live = true;
    let last = 0;
    const reload = () => {
      const id = ++last;
      void readPreferences().then(({ value }) => {
        if (live && id === last) configure(value);
      }, report);
    };
    const stop = onAppEvent("vault:settings-file-changed", reload);
    void stop.then(() => {
      if (live) reload();
    }, report);
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten(), report);
    };
  }, [active, refresh, report]);

  useEffect(() => {
    if (!doc) return;
    let live = true;
    const session = generation.current;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const sync = async () => {
      try {
        await documents.policy(doc, policyOf(settings));
      } catch (e) {
        if (!live || generation.current !== session) return;
        if (e instanceof DocumentError && e.code === "busy") {
          retry = setTimeout(sync, 500);
        } else report(e);
      }
    };
    void sync();
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [doc, settings, report]);

  return {
    active,
    doc,
    setDoc,
    entries,
    sorting,
    settings,
    generation,
    resetSession,
    latestEntry,
    reorder,
  };
}
