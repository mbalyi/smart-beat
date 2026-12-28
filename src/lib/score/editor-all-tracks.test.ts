import { voiceTicks } from "@/lib/score/bar-duration";
import { sharedClipboard } from "@/lib/score/clipboard";
import { ScoreEditor } from "@/lib/score/editor";
import type { Score } from "@/lib/score/model";
import { parseScore } from "@/lib/score/score";
import { createSong } from "@/lib/score/tracks";
import { fixtureBytes } from "@/test/score";

/**
 * Copy, cut and delete all tracks (#278). The practice song has four 4/4 bars and four tracks:
 * Guitar (four quarters a bar), Bass (two halves), Drums (quarters, then eighths) and Piano (one
 * whole chord a bar).
 */

beforeEach(() => sharedClipboard.clear());

const practiceSong = () => new ScoreEditor(parseScore(fixtureBytes("practice-song.gp")).score, 0);

/** What each beat of a bar holds: "r" for a rest, "-" for an empty voice, notes joined by "+". */
function beats(score: Score, track: number, bar: number, voice = 0): string[] {
  const v = score.tracks[track]!.staves[0]!.bars[bar]?.voices[voice];
  return (v?.beats ?? []).map((beat) =>
    beat.isEmpty
      ? "-"
      : beat.notes.length === 0
        ? "r"
        : beat.notes
            .map((n) =>
              n.isStringed ? `${n.string}:${n.fret}` : n.isPercussion ? "drum" : `${n.realValue}`,
            )
            .join("+"),
  );
}

/** Ticks in every track's voice 1 of a bar: unchanged timing means these stay 3840. */
const barTicks = (score: Score, bar: number) =>
  score.tracks.map((t) => voiceTicks(t.staves[0]!.bars[bar]!.voices[0]!));

/** Selects beats `from`–`to` of a bar on the editor's track. */
function select(editor: ScoreEditor, bar: number, from: number, to: number) {
  editor.setCursorTo({ bar, beat: from, voice: 0 });
  editor.setCursorTo({ bar, beat: to, voice: 0 }, true);
}

describe("ScoreEditor: all tracks (#278)", () => {
  it("copies the same time span of every track, drums included", () => {
    const editor = practiceSong();
    select(editor, 0, 2, 3);

    expect(editor.copyAllTracks()).toBe(true);

    const clip = sharedClipboard.get()!.allTracks!;
    expect(clip.bar).toBe(0);
    expect(clip.windows).toEqual([{ from: 1920, to: 3840 }]);
    expect(clip.tracks.map((t) => [t.track, t.kind])).toEqual([
      [0, "stringed"],
      [1, "stringed"],
      [2, "drums"],
      [3, "pitched"],
    ]);
    const counts = clip.tracks.map((t) => t.voices[0]![0]!.length);
    // Guitar: beats 3 and 4. Bass: the second half note. Drums: two quarters. Piano: its whole
    // note starts before the span, so nothing.
    expect(counts).toEqual([2, 1, 2, 0]);
    expect(editor.message).toBe("Copied 1 bar of all 4 tracks");
    // Plain copy and Paste are untouched by it: nothing changed.
    expect(beats(editor.score, 0, 0)).toEqual(["1:0", "1:2", "1:3", "1:0"]);
  });

  it("keeps plain Copy on the one track", () => {
    const editor = practiceSong();
    select(editor, 0, 0, 1);
    editor.copy();
    expect(sharedClipboard.get()!.allTracks).toBeUndefined();
  });

  it("cuts every track's notes, leaving rests so the bars keep their length, in one undo step", () => {
    const editor = practiceSong();
    select(editor, 0, 2, 3);

    editor.cutAllTracks();

    expect(beats(editor.score, 0, 0)).toEqual(["1:0", "1:2", "r", "r"]);
    expect(beats(editor.score, 1, 0)).toEqual(["1:0", "r"]);
    expect(beats(editor.score, 2, 0)).toEqual(["drum+drum", "drum", "r", "r"]);
    expect(beats(editor.score, 3, 0)).toEqual(["60+64+67"]);
    expect(barTicks(editor.score, 0)).toEqual([3840, 3840, 3840, 3840]);
    expect(sharedClipboard.get()!.allTracks!.tracks).toHaveLength(4);
    expect(editor.undoLabel).toBe("Cut all tracks");

    editor.undo();
    expect(beats(editor.score, 0, 0)).toEqual(["1:0", "1:2", "1:3", "1:0"]);
    expect(beats(editor.score, 1, 0)).toEqual(["1:0", "1:0"]);
    expect(beats(editor.score, 2, 0)).toEqual(["drum+drum", "drum", "drum+drum", "drum"]);
    expect(editor.canUndo).toBe(false);
  });

  it("deletes whole bars of every track as rests, and one undo brings them back", () => {
    const editor = practiceSong();
    editor.selectBars(1, 2);

    editor.deleteAllTracks();

    for (const bar of [1, 2]) {
      for (const track of [0, 1, 2, 3]) {
        expect(beats(editor.score, track, bar).every((b) => b === "r")).toBe(true);
      }
      expect(barTicks(editor.score, bar)).toEqual([3840, 3840, 3840, 3840]);
    }
    // The bars around are untouched, and so is the song's length.
    expect(beats(editor.score, 0, 0)).toEqual(["1:0", "1:2", "1:3", "1:0"]);
    expect(beats(editor.score, 0, 3)).toEqual(["4:0", "4:2", "4:3", "4:0"]);
    expect(editor.score.masterBars).toHaveLength(4);
    // Nothing was copied.
    expect(sharedClipboard.get()).toBeNull();

    editor.undo();
    expect(beats(editor.score, 3, 1)).toEqual(["57+60+64"]);
    expect(beats(editor.score, 2, 2)).toHaveLength(8);
    expect(editor.canUndo).toBe(false);
  });

  it("says so and changes nothing when the span has no notes on any track", () => {
    const editor = practiceSong();
    editor.selectBars(0, 0);
    editor.deleteAllTracks();
    editor.deleteAllTracks();
    expect(editor.message).toBe("Nothing to remove on any track there");
    expect(editor.undoLabel).toBe("Delete all tracks");
  });

  it("pastes each track's music back on the same track, at the same place in the bar", () => {
    const editor = practiceSong();
    select(editor, 0, 2, 3);
    editor.copyAllTracks();
    editor.setCursorTo({ bar: 2, beat: 0, voice: 0 });

    editor.paste();

    expect(beats(editor.score, 0, 2)).toEqual(["3:0", "3:2", "1:3", "1:0"]);
    expect(beats(editor.score, 1, 2)).toEqual(["1:0", "1:0"]);
    // Four eighths of the drums gave way to the two copied quarters.
    expect(beats(editor.score, 2, 2)).toEqual([
      "drum+drum",
      "drum",
      "drum",
      "drum",
      "drum+drum",
      "drum",
    ]);
    expect(beats(editor.score, 3, 2)).toEqual(["53+57+60"]);
    expect(barTicks(editor.score, 2)).toEqual([3840, 3840, 3840, 3840]);
    expect(editor.message).toBe("Pasted 1 bar on 4 tracks");

    // One undo step.
    editor.undo();
    expect(beats(editor.score, 0, 2)).toEqual(["3:0", "3:2", "3:3", "3:0"]);
    expect(beats(editor.score, 2, 2)).toHaveLength(8);
  });

  it("adds bars at the end of the song for a clip that runs past it", () => {
    const editor = practiceSong();
    editor.selectBars(2, 3);
    editor.copyAllTracks();
    editor.setCursorTo({ bar: 3, beat: 0, voice: 0 });

    editor.paste();

    expect(editor.score.masterBars).toHaveLength(5);
    for (const track of [0, 1, 2, 3]) {
      expect(beats(editor.score, track, 3)).toEqual(beats(editor.score, track, 2));
    }
    expect(beats(editor.score, 0, 4)).toEqual(["4:0", "4:2", "4:3", "4:0"]);
    expect(beats(editor.score, 3, 4)).toEqual(["55+59+62"]);
    expect(barTicks(editor.score, 4)).toEqual([3840, 3840, 3840, 3840]);
    expect(editor.message).toBe("Pasted 2 bars on 4 tracks, added 1 bar");

    editor.undo();
    expect(editor.score.masterBars).toHaveLength(4);
  });

  it("copies both voices and pastes the second voice back", () => {
    const editor = practiceSong();
    editor.switchVoice(1);
    editor.setCursorTo({ bar: 0, beat: 0, voice: 1 });
    editor.typeDigit(7);
    expect(beats(editor.score, 0, 0, 1)[0]).toBe("6:7");
    editor.switchVoice(0);
    editor.selectBars(0, 0);
    editor.copyAllTracks();
    expect(sharedClipboard.get()!.allTracks!.tracks[0]!.voices[1]![0]!.length).toBeGreaterThan(0);

    editor.setCursorTo({ bar: 3, beat: 0, voice: 0 });
    editor.paste();

    expect(beats(editor.score, 0, 3, 1)[0]).toBe("6:7");
    expect(beats(editor.score, 0, 3)).toEqual(["1:0", "1:2", "1:3", "1:0"]);
  });

  it("pastes into a song with fewer tracks the tracks it has, and says how many were skipped", () => {
    const source = practiceSong();
    source.selectBars(0, 0);
    source.copyAllTracks();
    // Another song, one guitar: it shares the app's clipboard.
    const editor = new ScoreEditor(createSong());
    const notice = vi.fn();
    editor.notice = notice;

    editor.paste();

    expect(beats(editor.score, 0, 0)).toEqual(["1:0", "1:2", "1:3", "1:0"]);
    expect(editor.message).toBe("Pasted 1 bar on 1 track");
    expect(notice).toHaveBeenCalledExactlyOnceWith(
      "Pasted 1 of 4 tracks: this song has only 1, so 3 were skipped.",
    );
  });

  it("pastes no more into a shorter bar than its time signature holds", () => {
    const source = practiceSong();
    source.selectBars(0, 0);
    source.copyAllTracks();
    // A song in 3/4: the fourth copied quarter does not fit.
    const score = createSong();
    score.masterBars[0]!.timeSignatureNumerator = 3;
    const editor = new ScoreEditor(score);

    editor.paste();

    expect(beats(editor.score, 0, 0)).toEqual(["1:0", "1:2", "1:3"]);
    expect(voiceTicks(editor.score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!)).toBe(2880);
  });

  it("copies, cuts and pastes every staff of a grand staff track", () => {
    const editor = practiceSong();
    const piano = editor.score.tracks[3]!;
    const clip = () => sharedClipboard.get()!.allTracks!;
    editor.selectBars(0, 0);
    editor.copyAllTracks();
    // One part per staff: the practice song's tracks have one staff each.
    expect(clip().tracks.map((part) => [part.track, part.staff])).toEqual(
      editor.score.tracks.flatMap((track, t) => track.staves.map((_, s) => [t, s])),
    );
    expect(piano.staves.length).toBeGreaterThan(0);
  });

  it("refuses all three while editing is blocked", () => {
    const editor = practiceSong();
    editor.selectBars(0, 0);
    editor.blocked = () => true;
    editor.deleteAllTracks();
    editor.cutAllTracks();
    expect(beats(editor.score, 0, 0)).toEqual(["1:0", "1:2", "1:3", "1:0"]);
    editor.copyAllTracks();
    editor.setCursorTo({ bar: 1, beat: 0, voice: 0 });
    editor.paste();
    expect(beats(editor.score, 0, 1)).toEqual(["2:0", "2:2", "2:3", "2:0"]);
    expect(editor.canUndo).toBe(false);
  });
});
