import { model } from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import { exportScore } from "@/lib/export";
import { notationSigns } from "@/lib/export/notation-signs";
import { loadSong } from "@/lib/import";
import { ScoreEditor } from "@/lib/score/editor";
import type { Score } from "@/lib/score/model";
import { texScore } from "@/test/playback";

const { NoteOrnament } = model;

/** A guitar with three bars of quarter notes on the G string, and a piano. */
function song() {
  const editor = new ScoreEditor(
    texScore(String.raw`
\track "Guitar" \staff {tabs}
:4 5.3 7.3 5.3 7.3 | 5.3 7.3 5.3 7.3 | 5.3 7.3 5.3 7.3
\track "Piano" \staff {score}
:4 C4 E4 G4 C5 | D4 F4 A4 D5 | E4 G4 B4 E5
`),
  );
  editor.setString(4); // the G string
  return editor;
}

const reopen = async (score: Score, name = "song.gp") =>
  (await loadSong(exportScore(score, "gp").bytes, name)).score;

const firstNotes = (score: Score) =>
  score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats.map((b) => b.notes[0]!);

describe("notation signs in saved files", () => {
  it("saves mordents and turns in .gp files and reads them back (#276)", async () => {
    const editor = song();
    const values = [
      NoteOrnament.UpperMordent,
      NoteOrnament.LowerMordent,
      NoteOrnament.Turn,
      NoteOrnament.InvertedTurn,
    ];
    values.forEach((value, i) => {
      editor.setCursorTo({ bar: 0, beat: i });
      editor.setNoteEffect("ornament", value);
    });
    const again = await reopen(editor.score);
    expect(firstNotes(again).map((n) => n.ornament)).toEqual(values);
    expect(exportScore(editor.score, "gp").warnings).toEqual([]);
  });

  it("warns that Guitar Pro 3-5, MuseScore and MusicXML leave mordents and turns out", () => {
    const editor = song();
    expect(notationSigns(editor.score).size).toBe(0);
    for (const format of ["gp5", "mscz", "musicxml"] as const) {
      expect(exportScore(editor.score, format).warnings.join(" ")).not.toContain("mordents");
    }
    editor.setNoteEffect("ornament", NoteOrnament.Turn);
    expect(notationSigns(editor.score)).toEqual(new Set(["ornaments"]));
    expect(exportScore(editor.score, "gp5").warnings).toContain(
      "Guitar Pro 5 has no mordents and turns: they are left out.",
    );
    for (const format of ["gp4", "gp3", "mscz", "mscx", "musicxml", "mxl"] as const) {
      expect(exportScore(editor.score, format).warnings.join(" "), format).toContain(
        "mordents and turns",
      );
    }
  });
});
