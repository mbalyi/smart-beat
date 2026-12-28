import { useEffect, useEffectEvent, useRef, useState } from "react";

import { loadRecentEntries, onOpenRecent, onRecentChanged, type RecentFile } from "@/lib/tauri";

/** How many songs File › Open Recent remembers (mirrors `MAX_RECENT` in `src-tauri/src/recent.rs`). */
export const MAX_RECENT = 10;

/**
 * The recently used songs with the time each was last opened, saved or switched to (desktop app
 * only), most recent first and in the order of File › Open Recent, plus File › Open Recent
 * clicks, which call `onOpen` with the path. The list is read again whenever `version` changes (a
 * song was opened, saved, switched to or forgotten), when `shown` turns true (the start screen
 * is shown again), and when the native menu changed it (Clear Menu).
 */
/** `paths` in their order, each with the first time `known` has for it (0 when none). */
function withTimes(paths: readonly string[], known: readonly RecentFile[]): RecentFile[] {
  return paths.map((path) => known.find((entry) => entry.path === path) ?? { path, openedAt: 0 });
}

export function useRecentFiles(onOpen: (path: string) => void, version = 0, shown = true) {
  const [entries, setEntries] = useState<RecentFile[]>([]);
  const openPath = useEffectEvent(onOpen);
  const loaded = useRef(false);

  // Loaded at the start even when a song is shown first (the Practice together launcher lists
  // it too), and again when `version` changes or the start screen is shown again.
  useEffect(() => {
    if (!shown && loaded.current) return;
    loaded.current = true;
    let cancelled = false;
    loadRecentEntries().then(
      (list) => {
        if (!cancelled) setEntries(list);
      },
      (error: unknown) => console.warn("Could not load the recent files", error),
    );
    return () => {
      cancelled = true;
    };
  }, [version, shown]);

  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    const keep = (stop: () => void) => (disposed ? stop() : stops.push(stop));
    onOpenRecent((path) => openPath(path)).then(keep, console.error);
    // The event carries the paths only: they are shown at once, with the times read again.
    onRecentChanged((paths) => {
      setEntries((list) => withTimes(paths, list));
      loadRecentEntries().then(
        (fetched) =>
          setEntries((list) =>
            withTimes(
              list.map((entry) => entry.path),
              [...fetched, ...list],
            ),
          ),
        (error: unknown) => console.warn("Could not load the recent files", error),
      );
    }).then(keep, console.error);
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, []);

  return entries;
}
