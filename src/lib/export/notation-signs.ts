/**
 * Notation signs of the edit palette that some formats cannot hold (#272, #273, #276): saving
 * to one of them leaves the signs out and says so in the export warnings.
 */
import { model } from "@coderline/alphatab";

import type { Score } from "@/lib/score/model";

const { BarLineStyle, NoteOrnament, Ottavia, SimileMark } = model;

export type NotationSign =
  | "ornaments"
  | "clefs"
  | "doubleBarlines"
  | "dashedBarlines"
  | "barRepeats"
  | "slurs"
  | "stemDirections";

/** What each sign is called in a warning. */
export const SIGN_NAMES: Record<NotationSign, string> = {
  ornaments: "mordents and turns",
  clefs: "clef changes",
  doubleBarlines: "double barlines",
  dashedBarlines: "dashed barlines",
  barRepeats: "bar repeat signs",
  slurs: "slurs",
  stemDirections: "stem directions",
};

/** The signs `score` uses. */
export function notationSigns(score: Score): Set<NotationSign> {
  const found = new Set<NotationSign>();
  if (score.masterBars.some((m) => m.isDoubleBar)) found.add("doubleBarlines");
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        const previous = bar.previousBar;
        // A clef the staff changes to, or one with an octave (the first clef comes with the
        // instrument in every format).
        if (
          bar.clefOttava !== Ottavia.Regular ||
          (previous && (previous.clef !== bar.clef || previous.clefOttava !== bar.clefOttava))
        ) {
          found.add("clefs");
        }
        if (bar.barLineRight === BarLineStyle.Dashed) found.add("dashedBarlines");
        if (bar.simileMark !== SimileMark.None) found.add("barRepeats");
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
            if (beat.isLegatoOrigin) found.add("slurs");
            if (beat.preferredBeamDirection !== null) found.add("stemDirections");
            for (const note of beat.notes) {
              if (note.ornament !== NoteOrnament.None) found.add("ornaments");
            }
          }
        }
      }
    }
  }
  return found;
}

/** The warnings for the signs of `score` that `product` (e.g. "Guitar Pro 5") cannot hold. */
export function signWarnings(
  score: Score,
  product: string,
  lacking: readonly NotationSign[],
): string[] {
  const used = notationSigns(score);
  return lacking
    .filter((sign) => used.has(sign))
    .map((sign) => `${product} has no ${SIGN_NAMES[sign]}: they are left out.`);
}
