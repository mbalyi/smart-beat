import { model } from "@coderline/alphatab";

import {
  beatStart,
  beatsInWindow,
  spanWindows,
  timeline,
  writeWindow,
} from "@/lib/score/all-tracks";
import { emptyBeat, newBeat, newVoice, type Beat } from "@/lib/score/model";

const { Duration } = model;

/** A beat with one note (a fret on string 1) or a rest. */
function beat(duration: model.Duration, fret?: number): Beat {
  const b = newBeat(duration);
  if (fret !== undefined) {
    const note = new model.Note();
    note.string = 1;
    note.fret = fret;
    b.addNote(note);
  }
  return b;
}

/** "q5" (a quarter on fret 5), "hr" (a half rest)... */
const shape = (beats: readonly Beat[]) =>
  beats.map((b) => {
    const name = { [Duration.Whole]: "w", [Duration.Half]: "h", [Duration.Quarter]: "q" }[
      b.duration as number
    ];
    return `${name ?? b.duration}${b.notes.length > 0 ? b.notes[0]!.fret : "r"}`;
  });

describe("all-tracks spans (#278)", () => {
  it("times the written beats and leaves an empty voice's placeholder out", () => {
    const voice = newVoice([beat(Duration.Quarter, 1), beat(Duration.Half, 2)]);
    expect(timeline(voice).map((t) => [t.start, t.end])).toEqual([
      [0, 960],
      [960, 2880],
    ]);
    expect(beatStart(voice, 1)).toBe(960);
    expect(timeline(newVoice([emptyBeat()]))).toEqual([]);
  });

  it("makes one window per bar: the first from the start tick, the last to the end tick", () => {
    expect(spanWindows(2, 960, 4, 1920)).toEqual([
      { from: 960, to: Infinity },
      { from: 0, to: Infinity },
      { from: 0, to: 1920 },
    ]);
    expect(spanWindows(1, 0, 1, 960)).toEqual([{ from: 0, to: 960 }]);
  });

  it("takes the beats that start inside a window", () => {
    const voice = newVoice([1, 2, 3, 4].map((f) => beat(Duration.Quarter, f)));
    expect(shape(beatsInWindow(voice, { from: 960, to: 2880 }))).toEqual(["q2", "q3"]);
    expect(beatsInWindow(undefined, { from: 0, to: Infinity })).toEqual([]);
  });

  it("writes over the beats in the window and keeps the rest of the bar in place", () => {
    const voice = newVoice([1, 2, 3, 4].map((f) => beat(Duration.Quarter, f)));
    writeWindow(voice, { from: 960, to: 2880 }, [beat(Duration.Half, 9)]);
    expect(shape(voice.beats)).toEqual(["q1", "h9", "q4"]);
  });

  it("shortens a rest that reaches into the window and fills up after the pasted beats", () => {
    const voice = newVoice([beat(Duration.Whole)]);
    writeWindow(voice, { from: 1920, to: Infinity }, [beat(Duration.Quarter, 5)]);
    expect(shape(voice.beats)).toEqual(["hr", "q5", "qr"]);
  });

  it("fills an empty voice with rests up to the window", () => {
    const voice = newVoice([emptyBeat()]);
    writeWindow(voice, { from: 960, to: Infinity }, [beat(Duration.Quarter, 3)]);
    expect(shape(voice.beats)).toEqual(["qr", "q3"]);
  });

  it("writes nothing for an empty clip", () => {
    const voice = newVoice([beat(Duration.Whole, 0)]);
    writeWindow(voice, { from: 0, to: Infinity }, []);
    expect(shape(voice.beats)).toEqual(["w0"]);
  });
});
