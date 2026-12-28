import type { UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { errorText } from "@/lib/errors";
import { loadFavourites, onFavouritesChanged, setFavourite, type Favourite } from "@/lib/tauri";

/** A starred tab, by its path. */
export const tabFavourite = (path: string): Favourite => ({ kind: "tab", path });
/** A starred separated song, by its library id. */
export const stemFavourite = (id: string): Favourite => ({ kind: "stem", id });

/** Whether two favourites name the same song. */
export const sameFavourite = (a: Favourite, b: Favourite): boolean =>
  a.kind === "tab" ? b.kind === "tab" && a.path === b.path : b.kind === "stem" && a.id === b.id;

/**
 * One store for the whole page (#279): every star button, the Favourites section and the menu
 * read the same list, so they stay in step. It loads and listens to `favourites-changed` while
 * anything uses it, once however many do.
 */
let items: Favourite[] = [];
const listeners = new Set<() => void>();
let stopListening: (() => void) | null = null;

function publish(next: Favourite[]) {
  items = next;
  listeners.forEach((listener) => listener());
}

function start() {
  let stopped = false;
  let unlisten: UnlistenFn | null = null;
  stopListening = () => {
    stopped = true;
    unlisten?.();
  };
  onFavouritesChanged(publish).then(
    (stop) => (stopped ? stop() : (unlisten = stop)),
    console.error,
  );
  loadFavourites().then(
    (list) => !stopped && publish(list),
    (error: unknown) => console.warn("Could not load the favourites", error),
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopListening?.();
      stopListening = null;
    }
  };
}

const snapshot = () => items;

/** Stars (`on`) or unstars a song; every star shows the change at once. */
export async function toggleFavourite(item: Favourite, on: boolean): Promise<void> {
  const before = items;
  publish(
    on
      ? [item, ...items.filter((f) => !sameFavourite(f, item))]
      : items.filter((f) => !sameFavourite(f, item)),
  );
  try {
    publish(await setFavourite(item, on));
  } catch (error) {
    publish(before);
    toast.error(on ? "Couldn't add to Favourites" : "Couldn't remove from Favourites", {
      description: errorText(error),
    });
  }
}

/** The starred songs (most recently starred first), and a way to star or unstar one. */
export function useFavourites() {
  const list = useSyncExternalStore(subscribe, snapshot, snapshot);
  const has = useCallback((item: Favourite) => list.some((f) => sameFavourite(f, item)), [list]);
  return { items: list, has, set: toggleFavourite };
}
