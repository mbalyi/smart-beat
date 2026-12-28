import { midi, model, rendering } from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import { ScoreEditor } from "@/lib/score/editor";
import { LEGATO, playSlursLegato } from "@/lib/score/effect-sound";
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

const { BarLineStyle, Clef, Ottavia, SimileMark } = model;
const staffBars = (editor: ScoreEditor, track = editor.cursor.track) =>
  editor.score.tracks[track]!.staves[0]!.bars;

/** A guitar with four bars of quarter notes and a piano, for bar level signs. */
function fourBars() {
  const editor = new ScoreEditor(
    texScore(String.raw`
\track "Guitar" \staff {tabs}
:4 5.3 7.3 5.3 7.3 | 5.3 7.3 5.3 7.3 | r.1 | r.1
\track "Piano" \staff {score}
:4 C4 E4 G4 C5 | D4 F4 A4 D5 | r.1 | r.1
`),
  );
  editor.setString(4);
  return editor;
}

describe("ScoreEditor: clefs (#272)", () => {
  it("writes a clef from the cursor's bar to the next clef change, and takes it off", () => {
    const editor = fourBars();
    const before = json(editor);
    const bars = staffBars(editor);
    bars[3]!.clef = Clef.C3; // a clef change already in bar 4
    editor.setCursorTo({ bar: 1, beat: 0 });
    editor.setClef(Clef.F4, Ottavia.Regular);
    expect(bars.map((b) => b.clef)).toEqual([Clef.G2, Clef.F4, Clef.F4, Clef.C3]);
    expect(editor.undoLabel).toBe("Change clef");
    expect(editor.message).toBe("Bars 2–3: bass clef");
    expect(editor.clefState(Clef.F4, Ottavia.Regular)).toBe("on");
    expect(editor.clefState(Clef.G2, Ottavia.Regular)).toBe("off");
    // The other track keeps its clef.
    expect(staffBars(editor, 1).map((b) => b.clef)).toEqual([Clef.G2, Clef.G2, Clef.G2, Clef.G2]);

    // Pressed again: back to the clef before.
    editor.setClef(Clef.F4, Ottavia.Regular);
    expect(bars.map((b) => b.clef)).toEqual([Clef.G2, Clef.G2, Clef.G2, Clef.C3]);
    expect(editor.undoLabel).toBe("Remove clef");
    editor.undo();
    editor.undo();
    bars[3]!.clef = Clef.G2;
    expect(json(editor)).toBe(before);
  });

  it("writes an octave clef on the selected bars only", () => {
    const editor = fourBars();
    editor.setCursorTo({ bar: 1, beat: 0 });
    editor.setCursorTo({ bar: 2, beat: 0 }, true);
    editor.setClef(Clef.G2, Ottavia._8vb);
    const bars = staffBars(editor);
    expect(bars.map((b) => b.clefOttava)).toEqual([
      Ottavia.Regular,
      Ottavia._8vb,
      Ottavia._8vb,
      Ottavia.Regular,
    ]);
    expect(editor.clefState(Clef.G2, Ottavia._8vb)).toBe("on");
  });

  it("is refused on drums", () => {
    const editor = song();
    editor.setTrack(2);
    editor.setClef(Clef.F4, Ottavia.Regular);
    expect(editor.canUndo).toBe(false);
  });
});

describe("ScoreEditor: barlines (#272)", () => {
  it("ends a bar with a double or dashed barline on every track, and back to normal", () => {
    const editor = fourBars();
    const before = json(editor);
    editor.setBarline("double");
    expect(editor.score.masterBars[0]!.isDoubleBar).toBe(true);
    expect(editor.barlineState("double")).toBe("on");
    expect(editor.message).toBe("Double barline after bar 1");

    editor.setBarline("dashed");
    expect(editor.score.masterBars[0]!.isDoubleBar).toBe(false);
    for (const track of [0, 1]) {
      expect(staffBars(editor, track)[0]!.barLineRight).toBe(BarLineStyle.Dashed);
    }
    expect(editor.barlineState("dashed")).toBe("on");
    expect(editor.barlineState("double")).toBe("off");

    // Pressed again: a normal barline.
    editor.setBarline("dashed");
    expect(staffBars(editor)[0]!.barLineRight).toBe(BarLineStyle.Automatic);
    expect(editor.barlineState("normal")).toBe("on");

    editor.undo();
    editor.undo();
    editor.undo();
    expect(json(editor)).toBe(before);
  });

  it("sets the barline of every selected bar, mixed before", () => {
    const editor = fourBars();
    editor.setBarline("double");
    editor.setCursorTo({ bar: 1, beat: 0 }, true);
    expect(editor.barlineState("double")).toBe("mixed");
    editor.setBarline("double");
    expect(editor.score.masterBars.map((m) => m.isDoubleBar)).toEqual([true, true, false, false]);
  });
});

describe("ScoreEditor: bar repeat signs (#272)", () => {
  it("repeats the previous bar, says when it replaces notes, and plays the bar again", () => {
    const editor = fourBars();
    editor.setCursorTo({ bar: 0, beat: 0 });
    expect(editor.canRepeatBars(1)).toBe(false);
    editor.setBarRepeat(1);
    expect(editor.canUndo).toBe(false);
    expect(editor.message).toBe("A bar repeat needs a bar before it");

    editor.setCursorTo({ bar: 1, beat: 0 });
    expect(editor.canRepeatBars(1)).toBe(true);
    expect(editor.barRepeatReplacesMusic(1)).toBe(true);
    const plain = noteOns(generateMidi(editor.score).file).filter((e) => e.track === 0);
    editor.setBarRepeat(1);
    const bars = staffBars(editor);
    expect(bars[1]!.simileMark).toBe(SimileMark.Simple);
    expect(bars[1]!.voices[0]!.beats.every((b) => b.notes.length === 0)).toBe(true);
    expect(editor.barRepeatState(1)).toBe("on");
    expect(editor.undoLabel).toBe("Add bar repeat");
    // Only this track: the piano keeps its bar.
    expect(staffBars(editor, 1)[1]!.simileMark).toBe(SimileMark.None);
    // Bar 2 plays bar 1's notes (frets 5 7 5 7 on the G string) instead of its own.
    const played = noteOns(generateMidi(editor.score).file).filter((e) => e.track === 0);
    expect(played.map((e) => e.noteKey)).toEqual(plain.map((e) => e.noteKey));

    // Pressed again: the sign goes (the bar stays empty).
    editor.setBarRepeat(1);
    expect(bars[1]!.simileMark).toBe(SimileMark.None);
    editor.undo();
    editor.undo();
    expect(bars[1]!.voices[0]!.beats[0]!.notes[0]!.fret).toBe(5);
  });

  it("repeats the previous two bars on this bar and the next", () => {
    const editor = fourBars();
    editor.setCursorTo({ bar: 1, beat: 0 });
    expect(editor.canRepeatBars(2)).toBe(false);
    editor.setCursorTo({ bar: 2, beat: 0 });
    expect(editor.canRepeatBars(2)).toBe(true);
    expect(editor.barRepeatReplacesMusic(2)).toBe(false); // two empty bars
    editor.setBarRepeat(2);
    const bars = staffBars(editor);
    expect(bars.map((b) => b.simileMark)).toEqual([
      SimileMark.None,
      SimileMark.None,
      SimileMark.FirstOfDouble,
      SimileMark.SecondOfDouble,
    ]);
    editor.setCursorTo({ bar: 3, beat: 0 });
    expect(editor.barRepeatState(2)).toBe("on");
    editor.setBarRepeat(2);
    expect(bars.map((b) => b.simileMark)).toEqual([0, 0, 0, 0]);
    editor.setCursorTo({ bar: 3, beat: 0 });
    expect(editor.canRepeatBars(2)).toBe(false); // no bar after the last one
  });

  it("takes the sign off when something is typed into the bar, in the same undo step", () => {
    const editor = fourBars();
    editor.setCursorTo({ bar: 2, beat: 0 });
    editor.setBarRepeat(2);
    editor.setCursorTo({ bar: 3, beat: 0 });
    editor.typeDigit(3);
    const bars = staffBars(editor);
    expect(bars[2]!.simileMark).toBe(SimileMark.None);
    expect(bars[3]!.simileMark).toBe(SimileMark.None);
    expect(bars[3]!.voices[0]!.beats[0]!.notes[0]!.fret).toBe(3);
    editor.undo();
    expect(bars[2]!.simileMark).toBe(SimileMark.FirstOfDouble);
    expect(bars[3]!.simileMark).toBe(SimileMark.SecondOfDouble);
  });
});

describe("ScoreEditor: slurs (#273)", () => {
  it("slurs this note to the next, and takes the slur off again", () => {
    const editor = fourBars();
    const before = json(editor);
    editor.toggleSlur();
    expect(beatOf(editor, 0).isLegatoOrigin).toBe(true);
    expect(beatOf(editor, 1).isLegatoDestination).toBe(true);
    expect(beatOf(editor, 1).isLegatoOrigin).toBe(false);
    expect(editor.undoLabel).toBe("Add slur");
    expect(editor.slurState).toBe("on");
    // On the note the slur leads to, it is on too: pressing there takes the whole slur off.
    editor.setCursorTo({ bar: 0, beat: 1 });
    expect(editor.slurState).toBe("on");
    editor.toggleSlur();
    expect(beatOf(editor, 0).isLegatoOrigin).toBe(false);
    expect(editor.undoLabel).toBe("Remove slur");
    editor.undo();
    editor.undo();
    expect(json(editor)).toBe(before);
  });

  it("joins the selected notes under one slur, across a barline", () => {
    const editor = fourBars();
    editor.setCursorTo({ bar: 0, beat: 2 });
    editor.setCursorTo({ bar: 1, beat: 1 }, true);
    expect(editor.slurState).toBe("off");
    editor.toggleSlur();
    expect([2, 3].map((i) => beatOf(editor, i).isLegatoOrigin)).toEqual([true, true]);
    expect([0, 1].map((i) => beatOf(editor, i, 1).isLegatoOrigin)).toEqual([true, false]);
    expect(beatOf(editor, 1, 1).isLegatoDestination).toBe(true);
    expect(editor.slurState).toBe("on");
  });

  it("needs a next note, and is refused on drums", () => {
    const editor = fourBars();
    editor.setCursorTo({ bar: 1, beat: 3 }); // the next bar is a rest
    editor.toggleSlur();
    expect(editor.message).toBe("A slur needs a next note");
    expect(editor.canUndo).toBe(false);
    const drums = song();
    drums.setTrack(2);
    drums.toggleSlur();
    expect(drums.canUndo).toBe(false);
  });

  it("takes a slur off when the note it ends on is deleted at the end of the song", () => {
    const editor = new ScoreEditor(texScore(String.raw`\track "Guitar" \staff {tabs} :2 5.3 7.3`));
    editor.setString(4);
    editor.toggleSlur();
    expect(beatOf(editor, 0).isLegatoOrigin).toBe(true);
    editor.setCursorTo({ bar: 0, beat: 1 });
    editor.deleteBeats();
    expect(beatOf(editor, 0).nextBeat).toBeNull();
    expect(beatOf(editor, 0).isLegatoOrigin).toBe(false);
    editor.undo();
    expect(beatOf(editor, 0).isLegatoOrigin).toBe(true);
  });

  it("plays the slurred notes legato: each sounds into the next, which starts softer", () => {
    const editor = fourBars();
    const offsOf = (file: ReturnType<typeof generateMidi>["file"]) =>
      file.tracks
        .flatMap((t) => t.events)
        .filter((e): e is midi.NoteOffEvent => e instanceof midi.NoteOffEvent && e.track === 0)
        .map((e) => e.tick);
    const plain = generateMidi(editor.score);
    const plainOns = noteOns(plain.file).filter((e) => e.track === 0);
    editor.toggleSlur();
    const { file, lookup } = generateMidi(editor.score);
    expect(playSlursLegato(file, lookup)).toBe(1);
    const ons = noteOns(file).filter((e) => e.track === 0);
    // The first note now ends after the second one starts.
    expect(Math.min(...offsOf(file))).toBe(ons[1]!.tick + LEGATO.overlap);
    expect(Math.min(...offsOf(plain.file))).toBe(plainOns[1]!.tick);
    expect(ons[1]!.noteVelocity).toBe(plainOns[1]!.noteVelocity - LEGATO.softer);
    expect(ons[2]!.noteVelocity).toBe(plainOns[2]!.noteVelocity);
    // Note-offs stay in time order.
    for (const track of file.tracks) {
      const ticks = track.events.map((e) => e.tick);
      expect(ticks).toEqual([...ticks].sort((a, b) => a - b));
    }
  });
});

describe("ScoreEditor: tying a whole chord (#273)", () => {
  /** A piano chord (C E G), then an empty beat, then a chord with only the E. */
  function chords() {
    const editor = new ScoreEditor(
      texScore(String.raw`
\track "Piano" \staff {score}
:4 (C4 E4 G4) r (C4 E4 G4) E4
`),
    );
    return editor;
  }

  it("ties every note to the chord before, adding the missing ones, and unties it", () => {
    const editor = chords();
    const before = json(editor);
    editor.setCursorTo({ bar: 0, beat: 3 });
    expect(editor.tieChordState).toBe("off");
    editor.toggleTieChord();
    const beat = beatOf(editor, 3);
    expect(beat.notes.map((n) => n.realValue).sort()).toEqual([60, 64, 67]);
    expect(beat.notes.every((n) => n.isTieDestination)).toBe(true);
    expect(editor.undoLabel).toBe("Tie chord");
    expect(editor.tieChordState).toBe("on");

    editor.toggleTieChord();
    expect(beatOf(editor, 3).notes.every((n) => !n.isTieDestination)).toBe(true);
    expect(editor.undoLabel).toBe("Untie chord");
    editor.undo();
    editor.undo();
    expect(json(editor)).toBe(before);
  });

  it("ties a rest beat to the chord before it", () => {
    const editor = chords();
    editor.setCursorTo({ bar: 0, beat: 1 });
    editor.toggleTieChord();
    const beat = beatOf(editor, 1);
    expect(beat.notes).toHaveLength(3);
    expect(beat.notes.every((n) => n.isTieDestination)).toBe(true);
  });

  it("ties the notes of a guitar chord string by string", () => {
    const editor = new ScoreEditor(
      texScore(String.raw`
\track "Guitar" \staff {tabs}
:4 (0.6 2.5 2.4) 2.5 r r
`),
    );
    editor.setCursorTo({ bar: 0, beat: 1 });
    editor.toggleTieChord();
    const beat = beatOf(editor, 1);
    expect(beat.notes.map((n) => n.string).sort()).toEqual([1, 2, 3]);
    expect(beat.notes.every((n) => n.isTieDestination)).toBe(true);
  });

  it("says when there is nothing to tie to", () => {
    const editor = chords();
    editor.toggleTieChord();
    expect(editor.message).toBe("No notes before to tie to");
    expect(editor.canUndo).toBe(false);
  });
});

describe("ScoreEditor: stem direction (#273)", () => {
  it("points the stems up or down, and back to automatic", () => {
    const editor = fourBars();
    const before = json(editor);
    editor.setStemDirection("down");
    expect(beatOf(editor, 0).preferredBeamDirection).toBe(rendering.BeamDirection.Down);
    expect(editor.stemState("down")).toBe("on");
    expect(editor.stemState("up")).toBe("off");
    editor.setStemDirection("up");
    expect(beatOf(editor, 0).preferredBeamDirection).toBe(rendering.BeamDirection.Up);
    // Pressing the direction that is on: automatic.
    editor.setStemDirection("up");
    expect(beatOf(editor, 0).preferredBeamDirection).toBeNull();
    expect(editor.undoLabel).toBe("Automatic stems");
    editor.undo();
    editor.undo();
    editor.undo();
    expect(json(editor)).toBe(before);
  });

  it("points every selected beat's stems", () => {
    const editor = fourBars();
    editor.moveBeat(1, true);
    editor.moveBeat(1, true);
    editor.setStemDirection("down");
    expect([0, 1, 2, 3].map((i) => beatOf(editor, i).preferredBeamDirection)).toEqual([
      rendering.BeamDirection.Down,
      rendering.BeamDirection.Down,
      rendering.BeamDirection.Down,
      null,
    ]);
  });
});
