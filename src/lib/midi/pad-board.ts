/**
 * The pad board's model (ADR 0006). A cell is one physical pad of the controller.
 *
 * - What a pad SENDS: the note learned for it (`padNotes`), else `first + bank × count + index`
 *   (bank A starts at the first note, bank B one pad count higher, and so on).
 * - On a drum lane (drums, kit, SoundFont, plugin) a pad PLAYS what the device's pad map routes
 *   its note to, else the note itself; the cell shows that drum's name.
 * - On a pad bank lane there is no remap: a pad plays the pad slot whose key is the note it sends.
 */
import { newPad } from "@/lib/audio-lanes/midi";
import { DRUM_MIDI_MAP } from "@/lib/score/drum-map";
import type { MidiDeviceSettings, PadRoute, PadSlot } from "@/lib/tauri";

/** The banks a controller switches between. */
export const PAD_BANKS = 4;
/** The note a learned-notes list stores for a pad that was never learned. */
export const NOT_LEARNED = 255;
/**
 * The drum kit layout, pad 1 first: kick, snare, closed hat, open hat; side stick, clap, pedal
 * hat, crash; three toms, ride; low and high floor tom, ride bell, splash. The same list as
 * `preset_pads` in `src-tauri/src/midi/mapping.rs`.
 */
export const PAD_KIT: readonly number[] = [
  36, 38, 42, 46, 37, 39, 44, 49, 45, 47, 50, 51, 41, 43, 53, 55,
];

/** What the presets lay out: the drum kit, or each pad its own note. */
export type PadBoardPreset = "kit" | "perNote";

/** One pad of the controller as the board shows it. */
export interface PadCell {
  /** 0 … count-1 within the bank (pad 1 is 0, bottom left). */
  index: number;
  /** The pad over every bank (bank × count + index). */
  pad: number;
  /** The note the pad sends (learned, or the bank's default). */
  sends: number;
  /** The note it plays: the pad map's target on a drum lane, the sent note on a pad bank. */
  plays: number;
  label: string;
}

export interface PadBoardView {
  settings: MidiDeviceSettings | null;
  pads: readonly PadSlot[];
  count: number;
  bank: number;
  first: number;
  padLane: boolean;
}

const clampNote = (n: number) => Math.min(127, Math.max(0, n));
const drumName = (key: number) => DRUM_MIDI_MAP[key] ?? `Note ${key}`;

/** The note a pad sends when it was never learned: its place in the bank from the first note. */
export function defaultPadNote(first: number, pad: number): number {
  return clampNote(first + pad);
}

/** The note a pad sends: learned, else its default. */
export function padSends(settings: MidiDeviceSettings | null, first: number, pad: number): number {
  const learned = settings?.padNotes?.[pad];
  return learned !== undefined && learned <= 127 ? learned : defaultPadNote(first, pad);
}

/** The cells of one bank. */
export function padCells(view: PadBoardView): PadCell[] {
  const { settings, pads, count, bank, first, padLane } = view;
  const routes = settings?.pads ?? [];
  return Array.from({ length: count }, (_, index) => {
    const pad = bank * count + index;
    const sends = padSends(settings, first, pad);
    if (padLane) {
      const slot = pads.find((p) => p.key === sends);
      return { index, pad, sends, plays: sends, label: slot?.name || "Empty" };
    }
    const plays = routes.find((r) => r.from === sends)?.to ?? sends;
    return { index, pad, sends, plays, label: drumName(plays) };
  });
}

/**
 * The bank and cell that send a note, looking at the shown bank first, then the others; null
 * when no pad of any bank sends it.
 */
export function findPadForNote(
  view: PadBoardView,
  note: number,
): { bank: number; index: number } | null {
  const banks = [view.bank, ...Array.from({ length: PAD_BANKS }, (_, b) => b)];
  for (const bank of banks) {
    const index = padCells({ ...view, bank }).findIndex((c) => c.sends === note);
    if (index >= 0) return { bank, index };
  }
  return null;
}

/** A pad map with one note routed to a drum (no route when it plays itself). */
export function withRoute(routes: readonly PadRoute[], from: number, to: number): PadRoute[] {
  const rest = routes.filter((r) => r.from !== from);
  return from === to ? rest : [...rest, { from, to }];
}

/** What a preset makes a cell play: the kit drum for its place, or the bank's note for its place. */
function presetNote(preset: PadBoardPreset, cell: PadCell, first: number): number {
  return preset === "kit" ? (PAD_KIT[cell.index] ?? cell.sends) : defaultPadNote(first, cell.pad);
}

/**
 * Drum lanes: the device routes after a preset for the shown bank. "kit" routes the pads to the
 * drum kit layout, "perNote" makes each pad play its own note (pad 1 the bank's first note and up,
 * so no remap when the pads send their defaults), null clears the routes of the bank's pads.
 */
export function presetRoutes(
  routes: readonly PadRoute[],
  cells: readonly PadCell[],
  preset: PadBoardPreset | null,
  first: number,
): PadRoute[] {
  return cells.reduce<PadRoute[]>(
    (next, cell) =>
      withRoute(next, cell.sends, preset ? presetNote(preset, cell, first) : cell.sends),
    [...routes],
  );
}

/**
 * Pad bank lanes: the pads after a preset for the shown bank. Each pad gets a drum of the kit:
 * "kit" the kit layout, "perNote" the drum of the note it sends. A pad with a sample of its own
 * keeps it; a pad whose note has no drum stays as it is.
 */
export function presetPads(
  pads: readonly PadSlot[],
  cells: readonly PadCell[],
  preset: PadBoardPreset,
): PadSlot[] {
  return cells.reduce<PadSlot[]>(
    (next, cell) => {
      const existing = next.find((p) => p.key === cell.sends);
      if (existing?.sourceId || existing?.sample) return next;
      const drum = preset === "kit" ? PAD_KIT[cell.index] : cell.sends;
      if (drum === undefined || !DRUM_MIDI_MAP[drum]) return next;
      const name = drumName(drum);
      const slot = existing ? { ...existing, drum, name } : newPad(cell.sends, name, { drum });
      return [...next.filter((p) => p.key !== cell.sends), slot];
    },
    [...pads],
  );
}

/** A pad bank's pads with the slot of one note moved to another (a pad learned a new note). */
export function movePadSlot(pads: readonly PadSlot[], from: number, to: number): PadSlot[] {
  const slot = pads.find((p) => p.key === from);
  if (!slot || from === to) return [...pads];
  return [...pads.filter((p) => p.key !== from && p.key !== to), { ...slot, key: to }];
}

/** The learned notes with one pad's note set (pads before it that were never learned get 255). */
export function withPadNote(notes: readonly number[], pad: number, note: number): number[] {
  const next = [...notes];
  while (next.length <= pad) next.push(NOT_LEARNED);
  next[pad] = note;
  return next;
}

/** The device with its pad map and learned notes cleared (every pad plays what it sends). */
export function resetPadMap(settings: MidiDeviceSettings): MidiDeviceSettings {
  return { ...settings, pads: [], padNotes: [] };
}

/**
 * The device a pad bank lane saves: no remap for the notes its pads use, so each pad plays the
 * slot of the note it sends.
 */
export function padBankDevice(
  settings: MidiDeviceSettings,
  pads: readonly PadSlot[],
): MidiDeviceSettings {
  const keys = new Set(pads.map((p) => p.key));
  return { ...settings, pads: settings.pads.filter((r) => !keys.has(r.from)) };
}
