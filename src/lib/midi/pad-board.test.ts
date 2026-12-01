import { describe, expect, it } from "vitest";

import { newPad } from "@/lib/audio-lanes/midi";
import {
  findPadForNote,
  movePadSlot,
  PAD_KIT,
  padBankDevice,
  padCells,
  presetPads,
  presetRoutes,
  resetPadMap,
  withPadNote,
  withRoute,
  type PadBoardView,
} from "@/lib/midi/pad-board";
import type { MidiDeviceSettings } from "@/lib/tauri";

const device = (patch: Partial<MidiDeviceSettings> = {}): MidiDeviceSettings => ({
  name: "Pads",
  alias: "",
  enabled: true,
  offsetMs: 0,
  controlOnly: false,
  channel: null,
  transpose: 0,
  fixedVelocity: null,
  padLayout: "grid8",
  padNotes: [],
  pads: [],
  controls: [],
  ...patch,
});

const view = (patch: Partial<PadBoardView> = {}): PadBoardView => ({
  settings: device(),
  pads: [],
  count: 8,
  bank: 0,
  first: 36,
  padLane: false,
  ...patch,
});

describe("padCells", () => {
  it("sends the bank's notes from the first note, each bank one pad count higher", () => {
    expect(padCells(view()).map((c) => c.sends)).toEqual([36, 37, 38, 39, 40, 41, 42, 43]);
    expect(padCells(view({ bank: 1 })).map((c) => c.sends)).toEqual([
      44, 45, 46, 47, 48, 49, 50, 51,
    ]);
  });

  it("sends a learned note and, on a drum lane, plays the route of the note it sends", () => {
    const settings = device({ padNotes: [255, 60], pads: [{ from: 60, to: 38 }] });
    const [kick, learned] = padCells(view({ settings }));
    expect(kick).toMatchObject({ sends: 36, plays: 36, label: "Kick (hit)" });
    expect(learned).toMatchObject({ sends: 60, plays: 38, label: "Snare (hit)" });
  });

  it("keys a pad bank's slots by the note each pad sends, with no remap", () => {
    const settings = device({ pads: [{ from: 36, to: 64 }] });
    const pads = [newPad(36, "Boom")];
    const [first, second] = padCells(view({ settings, pads, padLane: true }));
    expect(first).toMatchObject({ sends: 36, plays: 36, label: "Boom" });
    expect(second).toMatchObject({ sends: 37, plays: 37, label: "Empty" });
  });
});

describe("presets", () => {
  it("routes a drum lane's bank to the drum kit, one note per pad, or as sent", () => {
    const cells = padCells(view({ bank: 1 }));
    const kit = presetRoutes([{ from: 10, to: 11 }], cells, "kit", 36);
    expect(kit).toContainEqual({ from: 10, to: 11 });
    expect(kit).toContainEqual({ from: 44, to: 36 });
    expect(kit).toContainEqual({ from: 45, to: 38 });
    const labels = padCells(view({ bank: 1, settings: device({ pads: kit }) })).map((c) => c.label);
    expect(labels.slice(0, 4)).toEqual([
      "Kick (hit)",
      "Snare (hit)",
      "Hi-Hat (closed)",
      "Hi-Hat (open)",
    ]);
    // The pads send their defaults, so one pad per note needs no remap at all.
    expect(presetRoutes(kit, cells, "perNote", 36)).toEqual([{ from: 10, to: 11 }]);
    expect(presetRoutes(kit, cells, null, 36)).toEqual([{ from: 10, to: 11 }]);
  });

  it("makes a learned pad play its own place in the bank with one pad per note", () => {
    const settings = device({ padNotes: [70] });
    const cells = padCells(view({ settings }));
    expect(presetRoutes([], cells, "perNote", 36)).toEqual([{ from: 70, to: 36 }]);
  });

  it("fills a pad bank with drums and keeps the pads that have a sample", () => {
    const sample = newPad(37, "My snare", { sourceId: "abc" });
    const cells = padCells(view({ pads: [sample], padLane: true }));
    const kit = presetPads([sample], cells, "kit");
    expect(kit.find((p) => p.key === 36)).toMatchObject({ drum: 36, name: "Kick (hit)" });
    expect(kit.find((p) => p.key === 37)).toBe(sample);
    expect(kit.find((p) => p.key === 38)).toMatchObject({ drum: PAD_KIT[2] });
    const labels = padCells(view({ pads: kit, padLane: true })).map((c) => c.label);
    expect(labels.slice(0, 3)).toEqual(["Kick (hit)", "My snare", "Hi-Hat (closed)"]);
    const perNote = presetPads(kit, cells, "perNote");
    expect(perNote.find((p) => p.key === 38)).toMatchObject({ drum: 38, name: "Snare (hit)" });
  });
});

describe("the pad map", () => {
  it("finds the pad that sends a note, in the shown bank first, then the others", () => {
    expect(findPadForNote(view(), 38)).toEqual({ bank: 0, index: 2 });
    expect(findPadForNote(view(), 45)).toEqual({ bank: 1, index: 1 });
    expect(findPadForNote(view(), 5)).toBeNull();
  });

  it("routes a note, dropping the route when it plays itself", () => {
    expect(withRoute([{ from: 36, to: 40 }], 36, 38)).toEqual([{ from: 36, to: 38 }]);
    expect(withRoute([{ from: 36, to: 40 }], 36, 36)).toEqual([]);
  });

  it("learns notes, moves a pad's slot with it and resets the map", () => {
    expect(withPadNote([], 2, 50)).toEqual([255, 255, 50]);
    expect(movePadSlot([newPad(37, "A"), newPad(48, "B")], 37, 48)).toEqual([
      expect.objectContaining({ key: 48, name: "A" }),
    ]);
    const messy = device({
      padNotes: [255, 48],
      pads: [
        { from: 36, to: 64 },
        { from: 37, to: 65 },
      ],
    });
    expect(resetPadMap(messy)).toMatchObject({ pads: [], padNotes: [] });
  });

  it("saves a pad bank's device without a remap of the notes its pads use", () => {
    const settings = device({
      pads: [
        { from: 36, to: 64 },
        { from: 90, to: 91 },
      ],
    });
    expect(padBankDevice(settings, [newPad(36, "Kick")]).pads).toEqual([{ from: 90, to: 91 }]);
  });
});
