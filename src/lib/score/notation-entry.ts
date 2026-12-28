/**
 * Notation signs a Guitar Pro 7 file has no field for (#272, #273), kept in Smart Beat's own entry
 * of the `.gp` archive next to the keyboard staves (`keyboard-staves.ts`; Guitar Pro ignores it)
 * and put back when the file is opened: dashed barlines.
 */
import { model } from "@coderline/alphatab";

import { smartBeatEntryOf } from "@/lib/score/keyboard-staves";
import { refinish, type Score } from "@/lib/score/model";

const { BarLineStyle } = model;

/** A bar by its track's, its staff's and its own place in the song. */
type BarPosition = [track: number, staff: number, bar: number];

const isIndex = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

const positions = (value: unknown, length: number): number[][] =>
  Array.isArray(value)
    ? value.filter(
        (p): p is number[] => Array.isArray(p) && p.length === length && p.every(isIndex),
      )
    : [];

/** The fields of the entry for `score`'s signs (none: an empty object). */
export function notationEntryOf(score: Score): Record<string, unknown> {
  const dashed: BarPosition[] = [];
  score.tracks.forEach((track, t) =>
    track.staves.forEach((staff, s) =>
      staff.bars.forEach((bar, b) => {
        if (bar.barLineRight === BarLineStyle.Dashed) dashed.push([t, s, b]);
      }),
    ),
  );
  return dashed.length > 0 ? { dashed } : {};
}

/** Puts the signs of a parsed entry back on `score`; true when there were any. */
export function restoreNotation(score: Score, entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const { dashed } = entry as { dashed?: unknown };
  let changed = false;
  for (const [t, s, b] of positions(dashed, 3)) {
    const bar = score.tracks[t!]?.staves[s!]?.bars[b!];
    if (!bar) continue;
    bar.barLineRight = BarLineStyle.Dashed;
    changed = true;
  }
  return changed;
}

/** Puts back the signs a Smart Beat file keeps in its own entry; false for any other file. */
export function restoreNotationOfFile(score: Score, bytes: Uint8Array): boolean {
  const data = smartBeatEntryOf(bytes);
  if (!data) return false;
  try {
    const changed = restoreNotation(score, JSON.parse(new TextDecoder().decode(data)));
    if (changed) refinish(score);
    return changed;
  } catch {
    // The song opens without them: a damaged entry is no reason to refuse the file.
    return false;
  }
}
