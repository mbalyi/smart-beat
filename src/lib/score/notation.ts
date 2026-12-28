/**
 * Notation signs of the edit palette that are not effects of a note or beat (#272): clefs,
 * double and dashed barlines and bar repeat signs. Pure functions on the model; the editor runs
 * them as undo steps (`editor.ts`) and the palette shows what they say (`palette-model.ts`).
 */
import { model, rendering } from "@coderline/alphatab";

import {
  clearBar,
  type Bar,
  type Beat,
  type Note,
  type Score,
  type Staff,
} from "@/lib/score/model";
import type { SmuflName } from "@/lib/score/smufl";

const { BarLineStyle, Clef, Ottavia, SimileMark } = model;

// --- Clefs --------------------------------------------------------------------------------------

export interface ClefChoice {
  id: string;
  /** "Treble clef": the tooltip and accessible name. */
  label: string;
  clef: model.Clef;
  ottava: model.Ottavia;
  glyph: SmuflName;
}

export const CLEFS: readonly ClefChoice[] = [
  { id: "treble", label: "Treble clef", clef: Clef.G2, ottava: Ottavia.Regular, glyph: "gClef" },
  { id: "bass", label: "Bass clef", clef: Clef.F4, ottava: Ottavia.Regular, glyph: "fClef" },
  { id: "alto", label: "Alto clef", clef: Clef.C3, ottava: Ottavia.Regular, glyph: "cClef" },
  { id: "tenor", label: "Tenor clef", clef: Clef.C4, ottava: Ottavia.Regular, glyph: "cClef" },
  {
    id: "percussion",
    label: "Percussion clef",
    clef: Clef.Neutral,
    ottava: Ottavia.Regular,
    glyph: "unpitchedPercussionClef1",
  },
  {
    id: "treble8va",
    label: "Treble clef, 8va (an octave higher)",
    clef: Clef.G2,
    ottava: Ottavia._8va,
    glyph: "gClef8va",
  },
  {
    id: "treble8vb",
    label: "Treble clef, 8vb (an octave lower)",
    clef: Clef.G2,
    ottava: Ottavia._8vb,
    glyph: "gClef8vb",
  },
  {
    id: "bass8vb",
    label: "Bass clef, 8vb (an octave lower)",
    clef: Clef.F4,
    ottava: Ottavia._8vb,
    glyph: "fClef8vb",
  },
];

/** "bass clef", for messages. */
export function clefName(clef: model.Clef, ottava: model.Ottavia): string {
  const found = CLEFS.find((c) => c.clef === clef && c.ottava === ottava);
  return (found?.label ?? "Clef").replace(/^\w/, (c) => c.toLowerCase());
}

export const hasClef = (bar: Bar, clef: model.Clef, ottava: model.Ottavia) =>
  bar.clef === clef && bar.clefOttava === ottava;

/** alphaTab's limit for a bass clef when it reads a Guitar Pro 3-5 file: the B below the bass staff. */
const BASS_CLEF_BELOW = 35;

/** The clef a staff starts with when nothing else is written: what taking a clef off goes back to. */
export function defaultClef(staff: Staff): { clef: model.Clef; ottava: model.Ottavia } {
  if (staff.isPercussion) return { clef: Clef.Neutral, ottava: Ottavia.Regular };
  const tunings = staff.stringTuning.tunings;
  const lowest = tunings.length > 0 ? Math.min(...tunings) : null;
  return {
    clef: lowest !== null && lowest < BASS_CLEF_BELOW ? Clef.F4 : Clef.G2,
    ottava: Ottavia.Regular,
  };
}

/**
 * The bars a clef set at `from` applies to: up to the next clef change (the bars that have the
 * clef `from` has now), or `from`–`to` for a selection of bars.
 */
export function clefRange(staff: Staff, from: number, to?: number): [number, number] {
  if (to !== undefined && to > from) return [from, to];
  const start = staff.bars[from];
  if (!start) return [from, from];
  let end = from;
  while (
    end + 1 < staff.bars.length &&
    hasClef(staff.bars[end + 1]!, start.clef, start.clefOttava)
  ) {
    end++;
  }
  return [from, end];
}

/** Writes a clef on the bars `from`–`to` of a staff. */
export function applyClef(
  staff: Staff,
  [from, to]: [number, number],
  clef: model.Clef,
  ottava: model.Ottavia,
): void {
  for (let i = from; i <= to; i++) {
    const bar = staff.bars[i];
    if (!bar) continue;
    bar.clef = clef;
    bar.clefOttava = ottava;
  }
}

/** The clef before bar `from` (the staff's default for the first bar): taking a clef off. */
export function clefBefore(
  staff: Staff,
  from: number,
): { clef: model.Clef; ottava: model.Ottavia } {
  const previous = staff.bars[from - 1];
  return previous ? { clef: previous.clef, ottava: previous.clefOttava } : defaultClef(staff);
}

// --- Barlines -----------------------------------------------------------------------------------

/** How a bar ends: a normal barline, two thin lines, or a dashed line. */
export type BarlineStyle = "normal" | "double" | "dashed";

export const BARLINES: readonly { style: BarlineStyle; label: string; glyph: SmuflName }[] = [
  { style: "normal", label: "Normal barline", glyph: "barlineSingle" },
  { style: "double", label: "Double barline", glyph: "barlineDouble" },
  { style: "dashed", label: "Dashed barline", glyph: "barlineDashed" },
];

const barsAt = (score: Score, index: number): Bar[] =>
  score.tracks.flatMap((track) =>
    track.staves.map((staff) => staff.bars[index]).filter((bar): bar is Bar => !!bar),
  );

/** The barline at the end of bar `index` (of every track). */
export function barlineOf(score: Score, index: number): BarlineStyle {
  const masterBar = score.masterBars[index];
  if (!masterBar) return "normal";
  const bars = barsAt(score, index);
  if (bars.some((bar) => bar.barLineRight === BarLineStyle.Dashed)) return "dashed";
  // Guitar Pro files mark a double bar on the master bar; their importers draw it on every bar.
  if (masterBar.isDoubleBar || bars.some((bar) => bar.barLineRight === BarLineStyle.LightLight)) {
    return "double";
  }
  return "normal";
}

/** Ends bar `index` with a barline of `style`, on every track. */
export function applyBarline(score: Score, index: number, style: BarlineStyle): void {
  const masterBar = score.masterBars[index];
  if (!masterBar) return;
  masterBar.isDoubleBar = style === "double";
  const right =
    style === "double"
      ? BarLineStyle.LightLight
      : style === "dashed"
        ? BarLineStyle.Dashed
        : BarLineStyle.Automatic;
  for (const bar of barsAt(score, index)) bar.barLineRight = right;
}

// --- Bar repeat signs ---------------------------------------------------------------------------

/** How many bars a bar repeats with its simile mark (0: none). */
export function barRepeatOf(bar: Bar | undefined): 0 | 1 | 2 {
  switch (bar?.simileMark) {
    case SimileMark.Simple:
      return 1;
    case SimileMark.FirstOfDouble:
    case SimileMark.SecondOfDouble:
      return 2;
    default:
      return 0;
  }
}

/**
 * The bars a "repeat the previous `count` bars" sign at `index` takes: the bar itself, or the
 * bar and the next one for two bars (the sign is drawn on the barline between them). Null when
 * there are not enough bars before it (or no next bar).
 */
export function barRepeatBars(staff: Staff, index: number, count: 1 | 2): number[] | null {
  if (index < count || index >= staff.bars.length) return null;
  if (count === 2 && index + 1 >= staff.bars.length) return null;
  return count === 1 ? [index] : [index, index + 1];
}

/** The bars of the repeat sign that bar `index` is part of (both bars of a two-bar sign). */
export function barRepeatGroup(staff: Staff, index: number): number[] {
  const bar = staff.bars[index];
  switch (bar?.simileMark) {
    case SimileMark.Simple:
      return [index];
    case SimileMark.FirstOfDouble:
      return staff.bars[index + 1]?.simileMark === SimileMark.SecondOfDouble
        ? [index, index + 1]
        : [index];
    case SimileMark.SecondOfDouble:
      return staff.bars[index - 1]?.simileMark === SimileMark.FirstOfDouble
        ? [index - 1, index]
        : [index];
    default:
      return [];
  }
}

/** Whether a bar holds notes or rests that someone wrote (a repeat sign would replace them). */
export const barHasMusic = (bar: Bar): boolean =>
  bar.voices.some((voice) => voice.beats.some((beat) => !beat.isEmpty && beat.notes.length > 0));

/**
 * Puts a "repeat the previous `count` bars" sign on bars `bars` (from {@link barRepeatBars}):
 * their music is replaced by the sign, which plays the bars before them.
 */
export function applyBarRepeat(staff: Staff, bars: readonly number[], count: 1 | 2): void {
  bars.forEach((index, i) => {
    const bar = staff.bars[index];
    if (!bar) return;
    clearBar(bar);
    bar.simileMark =
      count === 1
        ? SimileMark.Simple
        : i === 0
          ? SimileMark.FirstOfDouble
          : SimileMark.SecondOfDouble;
  });
}

/** Takes the repeat sign off the bars `bars`: they are empty bars again. */
export function removeBarRepeat(staff: Staff, bars: readonly number[]): void {
  for (const index of bars) {
    const bar = staff.bars[index];
    if (bar) bar.simileMark = SimileMark.None;
  }
}

// --- Slurs and stems (#273) ---------------------------------------------------------------------

/**
 * Whether a beat is under a slur. A slur is Guitar Pro's legato slur: every beat of it but the
 * last starts a legato (`isLegatoOrigin`), which alphaTab draws as one arc over the notes and the
 * `.gp` file keeps.
 */
export const inSlur = (beat: Beat): boolean => beat.isLegatoOrigin || beat.isLegatoDestination;

/** The beats of the slur `beat` is under, in order (none when it is not under one). */
export function slurOf(beat: Beat): Beat[] {
  if (!inSlur(beat)) return [];
  let first = beat;
  while (first.previousBeat?.isLegatoOrigin) first = first.previousBeat;
  const beats = [first];
  for (let b = first; b.isLegatoOrigin && b.nextBeat; b = b.nextBeat) beats.push(b.nextBeat);
  return beats;
}

/** Slurs the beats: from the first to the last (every beat but the last starts a legato). */
export function applySlur(beats: readonly Beat[]): void {
  beats.slice(0, -1).forEach((beat) => {
    beat.isLegatoOrigin = true;
  });
}

/** Takes the slurs off the beats (each one as a whole). */
export function removeSlurs(beats: readonly Beat[]): void {
  for (const beat of beats.flatMap(slurOf)) beat.isLegatoOrigin = false;
}

export type StemDirection = "up" | "down";

export const STEM_VALUES: Record<StemDirection, rendering.BeamDirection> = {
  up: rendering.BeamDirection.Up,
  down: rendering.BeamDirection.Down,
};

/** The note of `beat` that a tie from `origin` goes to: the same string, or the same pitch. */
export function tieTarget(beat: Beat, origin: Note): Note | null {
  if (origin.isStringed) return beat.getNoteOnString(origin.string);
  if (origin.isPercussion) return null;
  return beat.notes.find((n) => !n.isPercussion && n.realValue === origin.realValue) ?? null;
}
