import { act, renderHook, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LaneRow } from "@/components/audio-lanes/lane-row";
import { ScoreLanesBand } from "@/components/audio-lanes/score-lanes-band";
import { useAudioLanes, type AudioLanesController } from "@/components/audio-lanes/use-audio-lanes";
import {
  createLiveTakeStore,
  liveTakeOf,
  liveTakeStore,
  shownNotes,
} from "@/components/midi/live-take";
import { useMidiRecord } from "@/components/midi/use-midi-record";
import type { BarSpan } from "@/lib/audio-lanes/bar-bounds";
import { EMPTY_AUDIO, newMidiLane } from "@/lib/audio-lanes/model";
import type { SongGrid } from "@/lib/audio-lanes/sync";
import type { RecordedEvent } from "@/lib/midi/record";
import { mixerReducer } from "@/lib/score/mixer";
import { PlayheadStore } from "@/lib/score/playhead";
import type { AudioLanesSettings, MidiRecordedBatch, MixerSettings } from "@/lib/tauri";
import { renderWithProviders } from "@/test/render";

const midi = vi.hoisted(() => ({
  recorded: null as ((batch: unknown) => void) | null,
  stopped: [] as { ms: number; status: number; d1: number; d2: number }[],
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));

vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/tauri", async (original) => ({
  ...(await original<object>()),
  isTauri: () => true,
  midiRecordStart: vi.fn(async () => undefined),
  midiRecordStop: vi.fn(async () => midi.stopped),
  midiPanic: vi.fn(async () => undefined),
  onMidiEvent: vi.fn(async (name: string, handler: (payload: unknown) => void) => {
    if (name === "midi://recorded") midi.recorded = handler;
    return () => {
      if (name === "midi://recorded") midi.recorded = null;
    };
  }),
}));

/** Eight bars of 4/4 at 120 bpm: a bar is 2 s. */
const grid: SongGrid = {
  barTimes: Array.from({ length: 8 }, (_, i) => i * 2000),
  beats: Array(8).fill(4),
};

const on = (ms: number, pitch: number, vel = 100): RecordedEvent => ({
  ms,
  status: 0x90,
  d1: pitch,
  d2: vel,
});
const off = (ms: number, pitch: number): RecordedEvent => ({ ms, status: 0x80, d1: pitch, d2: 0 });

describe("the live take", () => {
  it("lets a held note grow with the playhead, from the take start to the playhead", () => {
    const spot = { laneId: "m", fromMs: 1000, span: null, loop: false };
    const events = [on(1200, 60), off(1400, 60), on(1500, 64)];
    const early = liveTakeOf(events, { ...spot, playheadMs: 1600 });
    expect(early.startMs).toBe(1000);
    expect(early.endMs).toBe(1600);
    expect(shownNotes(early).map((n) => [n.pitch, n.startMs, n.lenMs])).toEqual([
      [60, 1200, 200],
      [64, 1500, 100],
    ]);
    const later = liveTakeOf(events, { ...spot, playheadMs: 2500 });
    expect(later.endMs).toBe(2500);
    expect(shownNotes(later)[1]!.lenMs).toBe(1000);
    // Ids follow the notes' places, so a redraw keeps the same shapes.
    expect(shownNotes(later).map((n) => n.id)).toEqual(shownNotes(early).map((n) => n.id));
  });

  it("keeps a punch to its span and shows only the current round of a loop", () => {
    const span = { startMs: 2000, endMs: 4000 };
    const events = [on(1500, 50), off(1600, 50), on(2100, 60), off(2200, 60)];
    const punched = liveTakeOf(events, {
      laneId: "m",
      fromMs: 2000,
      span,
      loop: false,
      playheadMs: 3000,
    });
    expect(shownNotes(punched).map((n) => n.pitch)).toEqual([60]);
    expect([punched.startMs, punched.endMs]).toEqual([2000, 3000]);
    // The pre-roll before the span draws nothing yet.
    expect(
      liveTakeOf([], { laneId: "m", fromMs: 2000, span, loop: false, playheadMs: 1500 }).endMs,
    ).toBe(2000);

    const loop = { laneId: "m", fromMs: 2000, span, loop: true };
    const round2 = [...events, on(3500, 70), off(3600, 70), on(2300, 72), off(2400, 72)];
    expect(
      shownNotes(liveTakeOf(round2, { ...loop, playheadMs: 2500 })).map((n) => n.pitch),
    ).toEqual([72]);
    // The loop went round and nothing is played yet in this round.
    const wrapped = liveTakeOf(events.concat([on(3500, 70), off(3600, 70)]), {
      ...loop,
      playheadMs: 2100,
    });
    expect(wrapped.passes).toEqual([]);
  });
});

describe("recording a MIDI lane streams the take", () => {
  let frames: FrameRequestCallback[] = [];
  let now = 0;
  const frame = (ms = 40) => {
    now += ms;
    const run = frames;
    frames = [];
    act(() => run.forEach((cb) => cb(now)));
  };

  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    localStorage.setItem(
      "smart-beat:midi-record",
      JSON.stringify({ mode: "take", span: "playhead", countIn: false, preRollBars: 0 }),
    );
    midi.stopped = [];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function setup() {
    const live = createLiveTakeStore();
    const position = { ms: 2000 };
    const lane = newMidiLane("Keys", undefined, "keys");
    const lanes = {
      audio: { ...EMPTY_AUDIO, lanes: [lane] },
      apply: vi.fn(),
      lineMs: () => position.ms,
    } as unknown as AudioLanesController;
    const transport = {
      seekToBar: vi.fn(),
      playPause: vi.fn(),
      pause: vi.fn(),
      setCountIn: vi.fn(),
      setLoop: vi.fn(),
      outputLatencySeconds: () => 0,
    };
    const hook = renderHook(() =>
      useMidiRecord({
        lanes,
        grid,
        transport: () => transport,
        startBar: () => 1,
        range: () => null,
        ensureEngine: () => true,
        live,
      }),
    );
    return { hook, live, lanes, position };
  }

  const emit = async (events: RecordedEvent[]) => {
    await act(async () => midi.recorded?.({ events } satisfies MidiRecordedBatch));
  };

  it("draws the notes so far, a held note up to the playhead", async () => {
    const { hook, live, position } = setup();
    await act(() => hook.result.current.start("keys"));
    await vi.waitFor(() => expect(midi.recorded).not.toBeNull());
    await emit([on(2100, 60), off(2300, 60), on(2500, 64)]);
    position.ms = 2600;
    frame();
    expect(live.get()?.laneId).toBe("keys");
    expect(live.get()?.startMs).toBe(2000);
    expect(shownNotes(live.get()!).map((n) => [n.pitch, n.lenMs])).toEqual([
      [60, 200],
      [64, 100],
    ]);
    position.ms = 3000;
    frame();
    expect(shownNotes(live.get()!)[1]!.lenMs).toBe(500);
    expect(live.get()?.endMs).toBe(3000);
    // Messages that are not messages are left out.
    await act(async () => midi.recorded?.({ events: [{ ms: "x" }] }));
    await act(async () => midi.recorded?.(null));
    position.ms = 3100;
    frame();
    expect(shownNotes(live.get()!)).toHaveLength(2);
  });

  it("clears the take on Stop once the clip is on the lane, and at once on discard", async () => {
    const { hook, live, lanes, position } = setup();
    await act(() => hook.result.current.start("keys"));
    await vi.waitFor(() => expect(midi.recorded).not.toBeNull());
    await emit([on(2100, 60), off(2300, 60)]);
    position.ms = 2400;
    frame();
    expect(live.get()).not.toBeNull();
    midi.stopped = [on(2100, 60), off(2300, 60)];
    await act(() => hook.result.current.stop());
    expect(lanes.apply).toHaveBeenCalledTimes(1);
    // Still drawn until the next frame, when the clip is there.
    expect(live.get()).not.toBeNull();
    frame();
    expect(live.get()).toBeNull();

    await act(() => hook.result.current.start("keys"));
    await vi.waitFor(() => expect(midi.recorded).not.toBeNull());
    await emit([on(2100, 62)]);
    frame();
    expect(shownNotes(live.get()!).map((n) => n.pitch)).toEqual([62]);
    await act(() => hook.result.current.discard());
    expect(live.get()).toBeNull();
    expect(lanes.apply).toHaveBeenCalledTimes(1);
  });
});

/** Two MIDI lanes, both shown under the tabs; only "keys" is recorded on. */
function song(): AudioLanesSettings {
  return {
    ...EMPTY_AUDIO,
    lanes: [
      { ...newMidiLane("Keys", undefined, "keys"), shownInScore: true },
      { ...newMidiLane("Bass", undefined, "bass"), shownInScore: true },
    ],
  };
}

function Lanes({
  audio,
  children,
}: {
  audio: AudioLanesSettings;
  children: (lanes: AudioLanesController) => ReactNode;
}) {
  const [mix, setMix] = useState<MixerSettings>({ version: 3, master: 1, tracks: [], audio });
  const lanes = useAudioLanes({
    mix,
    changeMix: (action) => setMix((m) => mixerReducer(m, action)),
    loadSource: () => new Promise(() => {}),
    songPath: null,
    grid,
  });
  return <>{children(lanes)}</>;
}

const spans: BarSpan[] = Array.from({ length: 8 }, (_, i) => ({ x: 40 + i * 200, width: 200 }));
const take = () =>
  liveTakeOf([on(2100, 60), off(2300, 60), on(2500, 64)], {
    laneId: "keys",
    fromMs: 2000,
    span: null,
    loop: false,
    playheadMs: 3000,
  });

describe("the live take on the lanes", () => {
  afterEach(() => act(() => liveTakeStore.set(null)));

  it("is drawn under the tabs on the armed lane only, and goes when the take ends", () => {
    renderWithProviders(
      <Lanes audio={song()}>
        {(lanes) => (
          <ScoreLanesBand
            lanes={lanes}
            grid={grid}
            spans={spans}
            playhead={new PlayheadStore()}
            scroller={null}
            onOpenEditor={vi.fn()}
            onEffects={vi.fn()}
          />
        )}
      </Lanes>,
    );
    expect(screen.queryByTestId("midi-live-take")).toBeNull();
    act(() => liveTakeStore.set(take()));
    const keys = screen.getByTestId("band-lane-keys");
    const overlay = within(keys).getByTestId("midi-live-take");
    expect(overlay).toHaveAttribute("data-notes", "2");
    expect(within(overlay).getByTestId("midi-live-notes").querySelectorAll("rect")).toHaveLength(2);
    // Bar 1 starts at 240 px and the playhead (bar 1.5) is at 340 px.
    expect(overlay.style.left).toBe("240px");
    expect(overlay.style.width).toBe("100px");
    expect(within(screen.getByTestId("band-lane-bass")).queryByTestId("midi-live-take")).toBeNull();
    act(() => liveTakeStore.set(null));
    expect(screen.queryByTestId("midi-live-take")).toBeNull();
  });

  it("is drawn in the track list row of the armed lane only", () => {
    renderWithProviders(
      <Lanes audio={song()}>
        {(lanes) => (
          <ul>
            {lanes.audio.lanes.map((lane, index) => (
              <LaneRow
                key={lane.id}
                lanes={lanes}
                lane={lane}
                index={index}
                barWidth={20}
                barCount={8}
                grid={grid}
                playing
                onEffects={vi.fn()}
                onOpenEditor={vi.fn()}
              />
            ))}
          </ul>
        )}
      </Lanes>,
    );
    act(() => liveTakeStore.set(take()));
    const overlays = screen.getAllByTestId("midi-live-take");
    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toHaveAttribute("data-lane-id", "keys");
    expect(overlays[0]!.style.left).toBe("20px");
    expect(overlays[0]!.style.width).toBe("10px");
  });
});
