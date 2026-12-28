/**
 * Following another player in Practice together (#277): the view goes where their cursor is,
 * on their track, and keeps going there as they move. Only the view moves: nothing here edits
 * the tab or sends anything.
 */
import { locate, type RemotePlayer } from "@/lib/practice-together/shared-editing";
import type { Beat, Track } from "@/lib/score/model";
import type { EditSync } from "@/lib/score/ops/collab";
import type { Rect } from "@/lib/score/player";
import { scrollToShow, type ScrollView } from "@/lib/score/scroll-to-show";

/** What the view does to show the followed player. */
export interface FollowStep {
  /** The index of their track, to show it; null when it is the one shown already. */
  track: number | null;
  /** The beat their cursor is on, to scroll into view. */
  beat: Beat;
}

/** The player being followed, while they are still in the session (null: they left). */
export function followedPlayer(
  players: readonly RemotePlayer[],
  id: string | null,
): RemotePlayer | null {
  if (id === null) return null;
  return players.find((player) => player.id === id) ?? null;
}

/**
 * Where the view goes to show `player`: their track (when it is not the one shown) and their
 * beat. Null when their cursor cannot be found in this tab (no cursor yet, or a part this tab
 * does not have): then the view stays where it is.
 */
export function followStep(
  sync: EditSync | null,
  tracks: readonly Track[],
  shown: Track | null,
  player: RemotePlayer | null,
): FollowStep | null {
  if (!sync || !player?.cur) return null;
  const spot = locate(sync, player.cur);
  if (!spot) return null;
  const index = tracks.indexOf(spot.track);
  if (index < 0) return null;
  return { track: spot.track === shown ? null : index, beat: spot.beat };
}

/**
 * Where to scroll so the followed beat (`target`, in the view's content coordinates) is seen:
 * as little as possible, and not at all while it is in view. Null: stay.
 */
export function followScroll(
  target: Rect | null,
  view: ScrollView,
): { left: number; top: number } | null {
  if (!target) return null;
  // A little room around the beat, so their cursor is not cut by the edge of the view (or hidden
  // under a scrollbar) when the view only just brings it in.
  const x = Math.max(0, target.x - FOLLOW_MARGIN);
  const y = Math.max(0, target.y - FOLLOW_MARGIN);
  const padded = {
    x,
    y,
    w: target.x + target.w + FOLLOW_MARGIN - x,
    h: target.y + target.h + FOLLOW_MARGIN - y,
  };
  return scrollToShow(padded, view);
}

/** Room (px) kept around the followed beat when the view scrolls to it. */
export const FOLLOW_MARGIN = 24;

/** Keys that scroll the score or move the cursor in it: pressed by the player, following ends. */
const MOVING_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/**
 * Whether a key pressed in the score ends following: one that scrolls or moves the cursor, or
 * any key that types (an edit). Modifier keys alone, Tab (focus moves on) and Escape (handled on
 * its own) do not.
 */
export function keyEndsFollow(event: { key: string; metaKey?: boolean; ctrlKey?: boolean }) {
  if (MOVING_KEYS.has(event.key)) return true;
  if (event.key === "Tab" || event.key === "Escape") return false;
  if (event.key.length === 1) return !event.metaKey && !event.ctrlKey;
  return event.key === "Backspace" || event.key === "Delete" || event.key === "Enter";
}
