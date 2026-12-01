import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import type { AudioLanesController } from "@/components/audio-lanes/use-audio-lanes";
import type { RecordTransport } from "@/components/audio-lanes/use-record-audio";
import { liveTakeOf, liveTakeStore, type LiveTakeStore } from "@/components/midi/live-take";
import { addLane } from "@/lib/audio-lanes/edits";
import {
  DEFAULT_GRID,
  DEFAULT_QUANTIZE,
  gridAround,
  quantizeNotes,
} from "@/lib/audio-lanes/midi-edit";
import { newMidiLane } from "@/lib/audio-lanes/model";
import { timelineMsAtBar, type SongGrid } from "@/lib/audio-lanes/sync";
import { errorText } from "@/lib/errors";
import { readMidiPrefs, type MidiRecordPrefs } from "@/lib/midi/prefs";
import {
  applyRecording,
  eventsToPasses,
  punch,
  quietsLaneDuringTake,
  type Pass,
  type RecordedEvent,
} from "@/lib/midi/record";
import {
  isTauri,
  midiPanic,
  midiRecordStart,
  midiRecordStop,
  onMidiEvent,
  type MidiActivity,
  type MidiRecordedBatch,
} from "@/lib/tauri";

/** A recording is running on this lane. */
interface Session {
  laneId: string;
  prefs: MidiRecordPrefs;
  span: { startMs: number; endMs: number } | null;
  /** Where the take starts on the timeline when nothing is played before it (ms). */
  fromMs: number;
}

/** The live take is redrawn at most this often (ms): about 30 frames a second. */
const LIVE_FRAME_MS = 33;

/** The messages of a `midi://recorded` batch that look like messages (it comes from outside). */
function batchEvents(batch: unknown): RecordedEvent[] {
  const events = (batch as Partial<MidiRecordedBatch> | null)?.events;
  if (!Array.isArray(events)) return [];
  return events.filter(
    (e): e is RecordedEvent =>
      !!e &&
      Number.isFinite(e.ms) &&
      Number.isInteger(e.status) &&
      Number.isInteger(e.d1) &&
      Number.isInteger(e.d2),
  );
}

/** Writes a recording's notes into the tab (the "Write into the tab" destination). */
export type WriteToTab = (laneId: string, clipId: string) => void;

/**
 * Recording on a MIDI lane (ADR 0006): the song plays from the playhead (or loops or punches the
 * selected bars) with the count-in and pre-roll of the last choices, what is played on the armed
 * lane is collected by the MIDI input with the timeline position the player heard, and Stop puts
 * it on the lane (or a new lane, or into the tab) in the chosen record mode as one Undo step.
 * Discarding throws the take away; every note is let go either way (the lane's record keys call
 * `stop` and `discard`).
 */
export function useMidiRecord(env: {
  lanes: AudioLanesController;
  grid: SongGrid;
  transport: () => RecordTransport | null;
  startBar: () => number;
  range: () => { start: number; end: number } | null;
  ensureEngine: () => boolean;
  writeToTab?: WriteToTab;
  /** Where the take being recorded is shown (the app's one by default). */
  live?: LiveTakeStore;
}) {
  const envRef = useRef(env);
  useEffect(() => {
    envRef.current = env;
  });
  const session = useRef<Session | null>(null);
  const [recording, setRecording] = useState<string | null>(null);
  const [quietLane, setQuietLane] = useState<string | null>(null);
  const [hits, setHits] = useState(0);
  /** The messages streamed from the recorder during the take (timeline ms). */
  const streamed = useRef<RecordedEvent[]>([]);
  const liveStore = () => envRef.current.live ?? liveTakeStore;

  // Live feedback during the take: every note played on the armed lane is counted (the notes
  // themselves reach the lane when the take stops).
  useEffect(() => {
    if (!recording || !isTauri()) return;
    let alive = true;
    const off = onMidiEvent<MidiActivity>("midi://activity", (a) => {
      if (alive && a.kind === "note" && a.plays !== null) setHits((n) => n + 1);
    });
    return () => {
      alive = false;
      void off.then((stop) => Promise.resolve(stop())).catch(() => undefined);
    };
  }, [recording]);

  // The take as it is played: the recorder streams what it records, and the notes so far are
  // drawn on the lane up to the playhead (held notes grow with it), about 30 times a second. The
  // drawing reads a store of its own, so the workspace does not re-render.
  useEffect(() => {
    if (!recording) return;
    let alive = true;
    const off = onMidiEvent<MidiRecordedBatch>("midi://recorded", (batch) => {
      const events = batchEvents(batch);
      if (alive && events.length > 0) streamed.current = streamed.current.concat(events);
    });
    let frame = 0;
    let drawnAt = -Infinity;
    let drawn = "";
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const s = session.current;
      if (!s || now - drawnAt < LIVE_FRAME_MS) return;
      drawnAt = now;
      const playheadMs = envRef.current.lanes.lineMs();
      const key = `${streamed.current.length}:${Math.round(playheadMs)}`;
      if (key === drawn) return;
      drawn = key;
      liveStore().set(
        liveTakeOf(streamed.current, {
          laneId: s.laneId,
          playheadMs,
          fromMs: s.fromMs,
          span: s.span,
          loop: s.prefs.span === "loop",
        }),
      );
    };
    frame = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      void off.then((stop) => Promise.resolve(stop())).catch(() => undefined);
    };
  }, [recording]);

  // Leaving mid-take lets go of every note and of the recording.
  useEffect(
    () => () => {
      if (session.current) void midiRecordStop().catch(() => undefined);
      session.current = null;
      (envRef.current.live ?? liveTakeStore).set(null);
    },
    [],
  );

  const start = async (laneId: string) => {
    if (session.current) return;
    const { transport, startBar, range, ensureEngine, lanes, grid } = envRef.current;
    if (!ensureEngine()) return;
    const player = transport();
    if (!player) return;
    const prefs = readMidiPrefs();
    const selected = range();
    if (prefs.span !== "playhead" && !selected) {
      toast.info("Select the bars to record first", {
        description: "Drag across the bars in the score or on the time ruler.",
      });
      return;
    }
    const punchBar = prefs.span === "playhead" || !selected ? startBar() : selected.start;
    const playBar = Math.max(0, punchBar - prefs.preRollBars);
    const span =
      prefs.span !== "playhead" && selected
        ? {
            startMs: timelineMsAtBar(lanes.audio, grid, selected.start),
            endMs: timelineMsAtBar(lanes.audio, grid, selected.end + 1),
          }
        : null;
    try {
      await midiRecordStart(Math.min(1000, Math.max(0, player.outputLatencySeconds() * 1000)));
    } catch (error) {
      toast.error("Couldn't start recording", { description: errorText(error) });
      return;
    }
    player.pause();
    player.setLoop(prefs.span === "loop" ? selected : null);
    player.setCountIn(prefs.countIn);
    player.seekToBar(playBar);
    player.playPause();
    streamed.current = [];
    liveStore().set(null);
    session.current = {
      laneId,
      prefs,
      span,
      fromMs: span?.startMs ?? timelineMsAtBar(lanes.audio, grid, punchBar),
    };
    setHits(0);
    setQuietLane(quietsLaneDuringTake(prefs.mode, prefs.destination) ? laneId : null);
    setRecording(laneId);
  };

  const finish = async (keep: boolean) => {
    const s = session.current;
    if (!s) return;
    session.current = null;
    streamed.current = [];
    setRecording(null);
    setQuietLane(null);
    const live = liveStore();
    const shown = live.get();
    // A discarded take goes at once; a kept one stays drawn until its clip is on the lane (the
    // next frame), so the lane does not blink empty in between.
    if (!keep) live.set(null);
    try {
      await putOnLane(s, keep);
    } finally {
      if (keep)
        requestAnimationFrame(() => {
          if (live.get() === shown) live.set(null);
        });
    }
  };

  const putOnLane = async (s: Session, keep: boolean) => {
    const { transport, lanes, grid, writeToTab } = envRef.current;
    const player = transport();
    player?.pause();
    player?.setLoop(null);
    const stopMs = lanes.lineMs();
    let events: Awaited<ReturnType<typeof midiRecordStop>>;
    try {
      events = await midiRecordStop();
    } catch (error) {
      toast.error("Couldn't finish the recording", { description: errorText(error) });
      return;
    } finally {
      void midiPanic().catch(() => undefined);
    }
    if (!keep) return;
    let passes: Pass[] = eventsToPasses(events, stopMs);
    if (s.span) passes = passes.map((p) => punch(p, s.span!));
    if (s.prefs.inputQuantize) {
      const around = (ms: number) => gridAround(lanes.audio, grid, DEFAULT_GRID, ms);
      passes = passes.map((p) => ({
        ...p,
        notes: quantizeNotes(p.notes, 0, around, DEFAULT_QUANTIZE),
      }));
    }
    if (!passes.some((p) => p.notes.length > 0)) {
      toast.info("Nothing was recorded", {
        description: "Arm a MIDI lane, then play your pads, keyboard or the on-screen drums.",
      });
      return;
    }
    const source = lanes.audio.lanes.find((l) => l.id === s.laneId);
    let target = s.laneId;
    let clipId: string | null = null;
    lanes.apply((audio) => {
      let next = audio;
      if (s.prefs.destination === "newLane" && source) {
        const lane = newMidiLane(`${source.name} take`, source.instrument);
        next = addLane(next, lane);
        target = lane.id;
      }
      const result = applyRecording(next, target, passes, s.prefs.mode);
      clipId = result.clipId;
      return result.audio;
    });
    const notes = passes.reduce((n, p) => n + p.notes.length, 0);
    if (s.prefs.destination === "tab" && clipId && writeToTab) writeToTab(target, clipId);
    else toast.success(`Recorded ${notes} ${notes === 1 ? "note" : "notes"}.`);
  };

  return {
    /** The lane being recorded (null: none). */
    recording,
    /** The lane whose own notes are quiet under the take (null: none, they stay heard). */
    quietLane,
    /** Notes played during the take so far. */
    hits,
    start: (laneId: string) => start(laneId),
    stop: () => finish(true),
    discard: () => finish(false),
  };
}
