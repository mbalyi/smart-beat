import { act, screen, waitFor } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAudioLanes } from "@/components/audio-lanes/use-audio-lanes";
import type { RecordTransport } from "@/components/audio-lanes/use-record-audio";
import { MidiArmedBar } from "@/components/midi/midi-armed-bar";
import { useMidiRecord } from "@/components/midi/use-midi-record";
import { EMPTY_AUDIO, newMidiLane } from "@/lib/audio-lanes/model";
import type { SongGrid } from "@/lib/audio-lanes/sync";
import { DEFAULT_MIDI_PREFS, storeMidiPrefs, type MidiRecordPrefs } from "@/lib/midi/prefs";
import { mixerReducer } from "@/lib/score/mixer";
import type { MidiActivity, MixerSettings } from "@/lib/tauri";
import { renderWithProviders } from "@/test/render";
import { mockTauri } from "@/test/tauri";

/** What a MIDI take shows and asks of the engine while it runs (ADR 0006). */

const grid: SongGrid = {
  barTimes: Array.from({ length: 8 }, (_, i) => i * 2000),
  beats: Array(8).fill(4),
};
const transport: RecordTransport = {
  seekToBar: vi.fn(),
  playPause: vi.fn(),
  pause: vi.fn(),
  setCountIn: vi.fn(),
  setLoop: vi.fn(),
  outputLatencySeconds: () => 0.02,
};
const latest: { record: ReturnType<typeof useMidiRecord> | null } = { record: null };

function Recorder() {
  const [mix, setMix] = useState<MixerSettings>({
    version: 4,
    master: 1,
    tracks: [],
    audio: { ...EMPTY_AUDIO, lanes: [newMidiLane("Drums", { type: "drums" }, "lane")] },
  });
  const lanes = useAudioLanes({
    mix,
    changeMix: (action) => setMix((m) => mixerReducer(m, action)),
    loadSource: () => new Promise(() => {}),
    songPath: null,
    grid,
  });
  const record = useMidiRecord({
    lanes,
    grid,
    transport: () => transport,
    startBar: () => 1,
    range: () => null,
    ensureEngine: () => true,
  });
  useEffect(() => {
    latest.record = record;
  });
  return null;
}

/** A note (or another message) the MIDI input saw and played on the armed lane. */
const played = (
  number: number,
  kind: MidiActivity["kind"] = "note",
  plays: number | null = number,
) =>
  act(() =>
    emit("midi://activity", {
      device: "On-screen pads",
      kind,
      chan: 9,
      number,
      value: 100,
      plays,
    } satisfies MidiActivity),
  );

async function startTake(prefs: Partial<MidiRecordPrefs>) {
  storeMidiPrefs({ ...DEFAULT_MIDI_PREFS, countIn: false, preRollBars: 0, ...prefs });
  mockTauri({
    midi_record_start: () => null,
    midi_record_stop: () => [],
    audio_midi_panic: () => null,
  });
  renderWithProviders(<Recorder />);
  await act(async () => latest.record!.start("lane"));
}

beforeEach(() => {
  localStorage.clear();
  latest.record = null;
});

describe("useMidiRecord during a take", () => {
  it("quiets the lane's own notes for a new take, and gives them back when it stops", async () => {
    await startTake({ mode: "take" });
    expect(latest.record!.recording).toBe("lane");
    expect(latest.record!.quietLane).toBe("lane");
    await act(async () => latest.record!.discard());
    expect(latest.record!.quietLane).toBeNull();
  });

  it("keeps the lane's notes heard while overdubbing or recording to a new lane", async () => {
    await startTake({ mode: "overdub" });
    expect(latest.record!.recording).toBe("lane");
    expect(latest.record!.quietLane).toBeNull();
    await act(async () => latest.record!.discard());

    await startTake({ mode: "take", destination: "newLane" });
    expect(latest.record!.quietLane).toBeNull();
  });

  it("counts the notes played during the take, starting from zero each take", async () => {
    await startTake({});
    expect(latest.record!.hits).toBe(0);
    await played(38);
    await played(36);
    // A note off, a controller or a note the pad map ignores is not a hit.
    await played(38, "noteOff", null);
    await played(20, "cc", null);
    await played(99, "note", null);
    await waitFor(() => expect(latest.record!.hits).toBe(2));
    await act(async () => latest.record!.discard());
    await played(38);
    expect(latest.record!.hits).toBe(2);

    await act(async () => latest.record!.start("lane"));
    expect(latest.record!.hits).toBe(0);
  });
});

describe("MidiArmedBar while recording", () => {
  it("shows how many notes the take has so far", async () => {
    mockTauri({ midi_devices: () => [] });
    const bar = (hits: number) => (
      <MidiArmedBar
        laneName="Drums"
        recording
        hits={hits}
        onRecord={() => {}}
        onStop={() => {}}
        onCancel={() => {}}
        onDisarm={() => {}}
        onPadBoard={() => {}}
        onSettings={() => {}}
      />
    );
    const { rerender } = renderWithProviders(bar(1));
    expect(await screen.findByText("1 note")).toBeInTheDocument();
    rerender(bar(12));
    expect(screen.getByText("12 notes")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Recording on Drums");
    expect(screen.getByTestId("midi-activity-light")).toBeInTheDocument();
  });
});
