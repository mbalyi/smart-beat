import { useSyncExternalStore } from "react";

import { eventsToPasses, punch, type Pass, type RecordedEvent } from "@/lib/midi/record";

/**
 * What is being recorded on a MIDI lane right now (ADR 0006): the notes played so far, in
 * timeline ms, from the take's start to the playhead. Held notes reach the playhead. It is drawn
 * over the armed lane like a finished clip until the take stops.
 */
export interface LiveTake {
  laneId: string;
  /** The passes on screen: all of them, or the current round of a loop. */
  passes: readonly Pass[];
  /** Where the take starts on the timeline (ms). */
  startMs: number;
  /** Where it ends: the playhead (ms). */
  endMs: number;
}

/** Holds the live take, outside React state: only the overlays that draw it re-render. */
export interface LiveTakeStore {
  get: () => LiveTake | null;
  set: (take: LiveTake | null) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createLiveTakeStore(): LiveTakeStore {
  let current: LiveTake | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (take) => {
      if (take === current) return;
      current = take;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The app's live take (one recording at a time). */
export const liveTakeStore = createLiveTakeStore();

/** The live take on a lane (null: nothing is recorded there). Other lanes do not re-render. */
export function useLiveTake(laneId: string, store: LiveTakeStore = liveTakeStore): LiveTake | null {
  const read = () => {
    const take = store.get();
    return take && take.laneId === laneId ? take : null;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}

/** A jump back of the playhead larger than this (ms) means the loop went round. */
const WRAP_MS = 250;

/** Where a take is recorded and how far it has got. */
export interface LiveSpot {
  laneId: string;
  /** The playhead (timeline ms). */
  playheadMs: number;
  /** Where recording starts when nothing is played before it (ms). */
  fromMs: number;
  /** The punch or loop span (null: from the playhead on). */
  span: { startMs: number; endMs: number } | null;
  /** The span loops: only its current round is shown. */
  loop: boolean;
}

/**
 * The live take from the messages streamed so far, the way Stop will put them on the lane: the
 * same passes, cut to the punch or loop span. Notes get ids by their place, so a redraw keeps them.
 */
export function liveTakeOf(events: readonly RecordedEvent[], spot: LiveSpot): LiveTake {
  const { laneId, playheadMs, fromMs, span, loop } = spot;
  let passes = eventsToPasses(events, playheadMs);
  if (span) passes = passes.map((p) => punch(p, span));
  const lastMs = events.at(-1)?.ms ?? playheadMs;
  // A loop shows the round being played; one that has just begun is empty until its first note.
  if (loop) passes = playheadMs < lastMs - WRAP_MS ? [] : passes.slice(-1);
  passes = passes.map((p) => ({
    ...p,
    notes: p.notes.map((n, i) => ({ ...n, id: `live-${i}` })),
  }));
  const startMs = span ? span.startMs : Math.min(fromMs, ...passes.map((p) => p.startMs));
  const endMs = span
    ? Math.min(span.endMs, Math.max(span.startMs, playheadMs))
    : Math.max(startMs, playheadMs, ...passes.map((p) => p.endMs));
  return { laneId, passes, startMs, endMs };
}

/** The notes of a live take to draw: its last pass (the one heard, like a finished clip's take). */
export const shownNotes = (take: LiveTake) => take.passes.at(-1)?.notes ?? [];
