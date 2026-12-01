import { useRef } from "react";

import type { AudioLanesController } from "@/components/audio-lanes/use-audio-lanes";
import { addSource, updateLane } from "@/lib/audio-lanes/edits";
import { normalizeAudio } from "@/lib/audio-lanes/model";
import type { AudioLanesSettings, AudioSource, LaneInstrument, PadSlot } from "@/lib/tauri";

type Lanes = Pick<AudioLanesController, "beginGesture" | "applyQuiet" | "undo">;

interface LiveVisit {
  laneId: string;
  /** The lane's instrument when the pad board first changed it. */
  before: LaneInstrument;
  /** The lanes as the pad board last left them (to tell whether anything else changed since). */
  last: AudioLanesSettings | null;
}

/**
 * The pad board's hold on a pad bank lane (ADR 0006): every change of the pads is heard at once,
 * and the whole visit is one undo step. Discard takes the lane back to how it was: with Undo when
 * nothing else changed the lanes since (so no empty step is left), else by putting the instrument
 * back.
 */
export function usePadBoardLane(lanes: Lanes, laneId: string | null) {
  const visit = useRef<LiveVisit | null>(null);

  const change = (pads: PadSlot[], sources: readonly AudioSource[]) => {
    if (!laneId) return;
    lanes.applyQuiet((audio) => {
      const lane = audio.lanes.find((l) => l.id === laneId);
      // Only a pad bank's pads change: a drum, kit or SoundFont lane keeps its sound.
      if (lane?.instrument?.type !== "pads") return audio;
      if (!visit.current || visit.current.laneId !== laneId) {
        lanes.beginGesture();
        visit.current = { laneId, before: lane.instrument, last: null };
      }
      const next = updateLane(
        sources.reduce((a, source) => addSource(a, source), audio),
        laneId,
        { instrument: { type: "pads", pads } },
      );
      visit.current.last = next;
      return next;
    });
  };

  const discard = () => {
    const live = visit.current;
    visit.current = null;
    if (!live) return;
    let untouched = false;
    // Reads the lanes as they are now (an edit that changes nothing is not applied). The mix keeps
    // them normalized, so the board's last change is compared the same way.
    lanes.applyQuiet((audio) => {
      untouched =
        live.last !== null && JSON.stringify(audio) === JSON.stringify(normalizeAudio(live.last));
      return audio;
    });
    if (untouched && lanes.undo()) return;
    lanes.applyQuiet((audio) => updateLane(audio, live.laneId, { instrument: live.before }));
  };

  /** Save: what is on the lane stays (it is one undo step already). */
  const finish = () => {
    visit.current = null;
  };

  return { change, discard, finish };
}
