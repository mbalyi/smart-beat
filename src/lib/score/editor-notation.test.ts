import { model } from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import { ScoreEditor } from "@/lib/score/editor";
import { generateMidi, noteOns, texScore } from "@/test/playback";

const { NoteOrnament } = model;

/** A guitar with four quarter notes on the G string, a piano and drums: two bars each. */
function song() {
  const score = texScore(String.raw`
\track "Guitar" \staff {tabs}
:4 5.3 7.3 5.3 7.3 | 5.3 7.3 5.3 7.3
\track "Piano" \staff {score}
:4 C4 E4 G4 C5 | D4 F4 A4 D5
\track "Drums" \instrument percussion \articulation defaults
:4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)" | r.1
`);
  const editor = new ScoreEditor(score);
  editor.setString(4); // the G string
  return editor;
}

const json = (editor: ScoreEditor) => model.JsonConverter.scoreToJson(editor.score);
const beatOf = (editor: ScoreEditor, index: number, bar = 0, track = editor.cursor.track) =>
  editor.score.tracks[track]!.staves[0]!.bars[bar]!.voices[0]!.beats[index]!;

describe("ScoreEditor: mordents and turns (#276)", () => {
  it("puts one ornament on a note, replaces it with another and takes it off, undoably", () => {
    const editor = song();
    const before = json(editor);
    editor.setNoteEffect("ornament", NoteOrnament.UpperMordent);
    const note = () => beatOf(editor, 0).notes[0]!;
    expect(note().ornament).toBe(NoteOrnament.UpperMordent);
    expect(editor.undoLabel).toBe("Add ornament");
    expect(editor.message).toBe("Upper mordent");
    expect(editor.effectState("note", "ornament", NoteOrnament.UpperMordent)).toBe("on");
    expect(editor.describeCursor()).toContain("upper mordent");

    // One ornament per note: another one replaces it.
    editor.setNoteEffect("ornament", NoteOrnament.Turn);
    expect(note().ornament).toBe(NoteOrnament.Turn);
    expect(editor.undoLabel).toBe("Change ornament");
    expect(editor.effectState("note", "ornament", NoteOrnament.UpperMordent)).toBe("off");

    editor.setNoteEffect("ornament", NoteOrnament.None);
    expect(note().ornament).toBe(NoteOrnament.None);
    expect(editor.message).toBe("Ornament off");

    editor.undo();
    editor.undo();
    editor.undo();
    expect(json(editor)).toBe(before);
    editor.redo();
    expect(note().ornament).toBe(NoteOrnament.UpperMordent);
  });

  it("keeps a trill on the same note", () => {
    const editor = song();
    editor.setNoteEffect("trill", 2);
    editor.setNoteEffect("ornament", NoteOrnament.LowerMordent);
    const note = beatOf(editor, 0).notes[0]!;
    expect(note.isTrill).toBe(true);
    expect(note.ornament).toBe(NoteOrnament.LowerMordent);
  });

  it("puts the ornament on every note of the selection, with a mixed state before", () => {
    const editor = song();
    editor.setNoteEffect("ornament", NoteOrnament.InvertedTurn);
    editor.moveBeat(1, true);
    expect(editor.effectState("note", "ornament", NoteOrnament.InvertedTurn)).toBe("mixed");
    editor.setNoteEffect("ornament", NoteOrnament.InvertedTurn);
    expect([0, 1].map((i) => beatOf(editor, i).notes[0]!.ornament)).toEqual([
      NoteOrnament.InvertedTurn,
      NoteOrnament.InvertedTurn,
    ]);
  });

  it("is refused on drums", () => {
    const editor = song();
    editor.setTrack(2);
    editor.setNoteEffect("ornament", NoteOrnament.Turn);
    expect(beatOf(editor, 0).notes[0]!.ornament).toBe(NoteOrnament.None);
    expect(editor.message).toBe("Ornament isn't available on drum tracks");
  });

  it("is heard: alphaTab plays the ornament's notes before the main note", () => {
    const editor = song();
    const plain = noteOns(generateMidi(editor.score).file).length;
    editor.setNoteEffect("ornament", NoteOrnament.UpperMordent);
    expect(noteOns(generateMidi(editor.score).file).length).toBe(plain + 2);
    editor.setNoteEffect("ornament", NoteOrnament.Turn);
    expect(noteOns(generateMidi(editor.score).file).length).toBe(plain + 3);
  });
});
