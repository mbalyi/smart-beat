import { model, rendering } from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import { exportScore } from "@/lib/export";
import { notationSigns } from "@/lib/export/notation-signs";
import { loadSong } from "@/lib/import";
import { ScoreEditor } from "@/lib/score/editor";
import type { Score } from "@/lib/score/model";
import { texScore } from "@/test/playback";

const { BarLineStyle, Clef, NoteOrnament, Ottavia, SimileMark } = model;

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

  it("saves clefs, double and dashed barlines and bar repeats in .gp files (#272)", async () => {
    const editor = song();
    editor.setCursorTo({ bar: 1, beat: 0 });
    editor.setClef(Clef.F4, Ottavia._8vb);
    editor.setBarline("double");
    editor.setCursorTo({ bar: 0, beat: 0 });
    editor.setBarline("dashed");
    editor.setCursorTo({ bar: 2, beat: 0 });
    editor.setBarRepeat(1);
    const saved = exportScore(editor.score, "gp");
    expect(saved.warnings).toEqual([]);

    const again = (await loadSong(saved.bytes, "song.gp")).score;
    const bars = again.tracks[0]!.staves[0]!.bars;
    expect(bars.map((b) => [b.clef, b.clefOttava])).toEqual([
      [Clef.G2, Ottavia.Regular],
      [Clef.F4, Ottavia._8vb],
      [Clef.F4, Ottavia._8vb],
    ]);
    expect(again.masterBars.map((m) => m.isDoubleBar)).toEqual([false, true, false]);
    for (const track of again.tracks) {
      expect(track.staves[0]!.bars[0]!.barLineRight).toBe(BarLineStyle.Dashed);
    }
    expect(bars.map((b) => b.simileMark)).toEqual([
      SimileMark.None,
      SimileMark.None,
      SimileMark.Simple,
    ]);
    // The piano was not touched.
    expect(again.tracks[1]!.staves[0]!.bars.map((b) => b.simileMark)).toEqual([0, 0, 0]);
  });

  it("warns which formats leave clefs, barlines and bar repeats out (#272)", () => {
    const editor = song();
    editor.setCursorTo({ bar: 1, beat: 0 });
    editor.setClef(Clef.C3, Ottavia.Regular);
    editor.setBarline("dashed");
    editor.setCursorTo({ bar: 2, beat: 0 });
    editor.setBarRepeat(1);
    editor.setBarline("double");
    expect(notationSigns(editor.score)).toEqual(
      new Set(["clefs", "dashedBarlines", "barRepeats", "doubleBarlines"]),
    );
    const gp5 = exportScore(editor.score, "gp5").warnings;
    expect(gp5).toEqual(
      expect.arrayContaining([
        "Guitar Pro 5 has no clef changes: they are left out.",
        "Guitar Pro 5 has no dashed barlines: they are left out.",
        "Guitar Pro 5 has no bar repeat signs: they are left out.",
      ]),
    );
    // Guitar Pro 5 and MusicXML have double barlines; the MuseScore export does not.
    expect(gp5.join(" ")).not.toContain("double barlines");
    expect(exportScore(editor.score, "musicxml").warnings.join(" ")).not.toContain("double");
    expect(exportScore(editor.score, "mscz").warnings).toContain(
      "MuseScore has no double barlines: they are left out.",
    );
  });

  it("saves slurs and stem directions in .gp files, and stems in .gp5 (#273)", async () => {
    const editor = song();
    editor.setCursorTo({ bar: 0, beat: 1 });
    editor.setCursorTo({ bar: 1, beat: 0 }, true);
    editor.toggleSlur();
    editor.setCursorTo({ bar: 2, beat: 0 });
    editor.setStemDirection("down");
    editor.setCursorTo({ bar: 2, beat: 1 });
    editor.setStemDirection("up");
    expect(exportScore(editor.score, "gp").warnings).toEqual([]);

    const again = await reopen(editor.score);
    const bars = again.tracks[0]!.staves[0]!.bars;
    const legato = bars.flatMap((bar) => bar.voices[0]!.beats.map((b) => b.isLegatoOrigin));
    expect(legato.slice(0, 6)).toEqual([false, true, true, true, false, false]);
    const stems = (score: Score) =>
      score.tracks[0]!.staves[0]!.bars[2]!.voices[0]!.beats.map((b) => b.preferredBeamDirection);
    const expected = [rendering.BeamDirection.Down, rendering.BeamDirection.Up, null, null];
    expect(stems(again)).toEqual(expected);

    const gp5 = exportScore(editor.score, "gp5");
    expect(stems((await loadSong(gp5.bytes, "song.gp5")).score)).toEqual(expected);
    expect(gp5.warnings).toContain("Guitar Pro 5 has no slurs: they are left out.");
    expect(gp5.warnings.join(" ")).not.toContain("stem");
    expect(exportScore(editor.score, "gp4").warnings).toContain(
      "Guitar Pro 4 has no stem directions: they are left out.",
    );
    for (const format of ["mscz", "musicxml"] as const) {
      const warnings = exportScore(editor.score, format).warnings.join(" ");
      expect(warnings, format).toContain("slurs");
      expect(warnings, format).toContain("stem directions");
    }
  });
});
