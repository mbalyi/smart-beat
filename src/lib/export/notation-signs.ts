/**
 * Notation signs of the edit palette that some formats cannot hold (#272, #273, #276): saving
 * to one of them leaves the signs out and says so in the export warnings.
 */
import { model } from "@coderline/alphatab";

import type { Score } from "@/lib/score/model";

const { NoteOrnament } = model;

export type NotationSign = "ornaments";

/** What each sign is called in a warning. */
export const SIGN_NAMES: Record<NotationSign, string> = {
  ornaments: "mordents and turns",
};

/** The signs `score` uses. */
export function notationSigns(score: Score): Set<NotationSign> {
  const found = new Set<NotationSign>();
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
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
