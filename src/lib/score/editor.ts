/**
 * The score editor: an edit cursor and selection on one track, and the
 * commands that write music (notes, rests, durations, ties, tuplets, voices,
 * clipboard), with unlimited undo and redo.
 *
 * Like Guitar Pro 5, bars may hold more or less than their time signature
 * allows; the editor never moves music between bars on its own.
 *
 * The editor changes alphaTab's model directly and calls {@link refinish}
 * after every change. Listeners (the workspace) then re-render and regenerate
 * the MIDI.
 */
import { track, type TrackedEvent } from "@/lib/telemetry";
import { model } from "@coderline/alphatab";

import {
  sharedClipboard,
  type AllTracksClip,
  type ClipboardContent,
  type CopiedBeat,
  type EditorClipboard,
} from "@/lib/score/clipboard";
import { beatsInWindow, beatStart, spanWindows, writeWindow } from "@/lib/score/all-tracks";
import {
  beatTicks,
  fillDurations,
  restsFor,
  TOLERANCE as BAR_TOLERANCE,
  voiceTicks,
} from "@/lib/score/bar-duration";
import { chordOf, setChord, type ChordSpec } from "@/lib/score/chords";
import {
  activeEffectName,
  BEAT_EFFECTS,
  bendOf,
  effectAvailable,
  effectOff,
  effectText,
  harmonicValue,
  NOTE_EFFECTS,
  setBend,
  setWhammy,
  unavailableText,
  whammyOf,
  type BeatEffectId,
  type CurvePoint,
  type Effect,
  type NoteEffectId,
} from "@/lib/score/effects";
import { History } from "@/lib/score/history";
import { Snapshot } from "@/lib/score/snapshot";
import { keyAlteration } from "@/lib/score/keys";
import {
  appendMasterBar,
  insertMasterBar,
  removeMasterBar,
  barContent,
  clearBar,
  cloneBeat,
  cloneNote,
  ensureVoices,
  isStringed,
  masterBarContent,
  newBeat,
  placeholderBeats,
  refinish,
  drumNumber,
  drumNumberOf,
  staffContent,
  tuningOf,
  type Bar,
  type Beat,
  type MasterBar,
  type Note,
  type Score,
  type Staff,
  type Track,
  type Voice,
} from "@/lib/score/model";
import { DRUM_MIDI_MAP, drumNumberName } from "@/lib/score/drum-map";
import { NO_VALUE } from "@/lib/score/no-value";
import { MAX_REPEAT_COUNT } from "@/lib/score/structure";
import {
  applyBarline,
  applyBarRepeat,
  applyClef,
  applySlur,
  inSlur,
  removeSlurs,
  slurOf,
  STEM_VALUES,
  tieTarget,
  type StemDirection,
  barHasMusic,
  barlineOf,
  barRepeatBars,
  barRepeatGroup,
  barRepeatOf,
  BARLINES,
  clefBefore,
  clefName,
  clefRange,
  hasClef,
  removeBarRepeat,
  type BarlineStyle,
} from "@/lib/score/notation";
import { drumIdOf, drumValueFor, kitIndexOf } from "@/lib/score/drum-kit";
import { DRUM_TAB_LINES, drumLine, setDrumLine } from "@/lib/score/drum-lines";
import { drumTabString, placeDrums, realStaves } from "@/lib/score/drum-tab";
import {
  durationTicks,
  MAX_FRET,
  NO_TUPLET,
  QUARTER_TICKS,
  noteValueLabel,
  pitchFromLetter,
  pitchName,
  stepDuration,
  type Duration,
  type TrackKind,
  type Tuplet,
} from "@/lib/score/music";

const { Duration: D, GraceType } = model;

/** Where the cursor is. `string` is alphaTab's (1 = lowest string). */
export interface Cursor {
  track: number;
  /** 0 = voice 1, 1 = voice 2. */
  voice: number;
  bar: number;
  beat: number;
  /** Stringed tracks: the string the cursor is on (1 = lowest). */
  string: number;
  /** Pitched and drum tracks: the selected note (pitch or drum sound), if any. */
  pitch: number | null;
  /**
   * Drum tracks: the line of the drum tab the cursor is on (1 = bottom, 6 = top), also when
   * nothing is written on it (#178). Null until the cursor has been put on a line.
   */
  line: number | null;
}

export interface BeatPosition {
  bar: number;
  beat: number;
}

export interface Selection {
  /** Where the selection started (stays put while it is extended). */
  anchor: BeatPosition;
  /** Where it ends (moves with the cursor). */
  head: BeatPosition;
}

export const MAX_VOICES = 2;

/** How long after a digit a second digit makes a two-digit fret (as in Guitar Pro). */
export const TWO_DIGIT_MS = 1000;
/** Digits of a drum number ("4", "6") typed within this time belong together. */
export const DRUM_DIGITS_MS = 1200;

export function comparePositions(a: BeatPosition, b: BeatPosition): number {
  return a.bar - b.bar || a.beat - b.beat;
}

/** The selection's first and last beat, in song order. */
export function selectionRange(selection: Selection): [BeatPosition, BeatPosition] {
  return comparePositions(selection.anchor, selection.head) <= 0
    ? [selection.anchor, selection.head]
    : [selection.head, selection.anchor];
}

/** Where {@link replaceSelectionWithClip} put the pasted beats. */
export interface ReplacedRange {
  /** The first pasted beat. */
  first: BeatPosition;
  /** The last pasted beat. */
  last: BeatPosition;
  /** Empty bars inserted after the selection to make room for a longer clip. */
  addedBars: number;
}

/** Ticks a bar of this master bar's time signature holds. */
const barCapacity = (masterBar: MasterBar): number =>
  (QUARTER_TICKS * 4 * masterBar.timeSignatureNumerator) / masterBar.timeSignatureDenominator;

/** Copies of a beat with these note values; every copy after the first is tied to the one before. */
function splitBeat(
  beat: Beat,
  values: readonly { duration: Duration; dots: number }[],
  continued: boolean,
) {
  return values.map(({ duration, dots }, i) => {
    // Every piece is a copy: the beat itself may still be in the song (the beats after the
    // selection, or a preview that must change nothing).
    const piece = cloneBeat(beat);
    piece.duration = duration;
    piece.dots = dots;
    if (i > 0 || continued) for (const note of piece.notes) note.isTieDestination = true;
    return piece;
  });
}

/** How {@link replaceSelectionWithClip} lays out the music, bar by bar from the selection's start. */
interface FlowLayout {
  bars: Beat[][];
  first: BeatPosition;
  last: BeatPosition;
  addedBars: number;
}

/**
 * Lays the clip out from the selection's start (#228), without changing the score: each bar
 * is filled up to its length before the music goes on in the next one, a note that crosses a
 * bar line is split into tied notes (a rest into rests), and a tuplet that would cross starts
 * in the next bar instead. When the clip reaches the selection's last bar, the beats after the
 * selection follow it; otherwise they stay at the start of that bar.
 */
function flowLayout(
  score: Score,
  staff: Staff,
  voiceIndex: number,
  selection: Selection,
  clip: readonly Beat[],
): FlowLayout {
  const [start, end] = selectionRange(selection);
  const writtenBeats = (bar: number, from: number, to?: number) =>
    staff.bars[bar]!.voices[voiceIndex]!.beats.slice(from, to).filter((beat) => !beat.isEmpty);
  const before = writtenBeats(start.bar, 0, start.beat);
  const after = writtenBeats(end.bar, end.beat + 1);
  // Bars past the selection are new ones, in the time signature of its last bar.
  const capacity = (offset: number) =>
    barCapacity(score.masterBars[Math.min(start.bar + offset, end.bar)]!);

  const bars: Beat[][] = [[...before]];
  let used = before.reduce((sum, beat) => sum + beatTicks(beat), 0);
  const nextBar = () => {
    bars.push([]);
    used = 0;
  };
  const place = (beat: Beat) => {
    const total = beatTicks(beat);
    let remaining = total;
    // Part of the beat is already placed: what follows is copies (tied, for notes).
    let continued = false;
    const isTuplet = beat.tupletNumerator !== 1 || beat.tupletDenominator !== 1;
    for (;;) {
      const room = capacity(bars.length - 1) - used;
      if (remaining <= room + BAR_TOLERANCE) {
        const pieces =
          continued || remaining !== total
            ? splitBeat(beat, fillDurations(remaining), continued)
            : [beat];
        bars.at(-1)!.push(...pieces);
        used += remaining;
        return;
      }
      const head = isTuplet ? [] : fillDurations(room);
      if (head.length > 0) {
        bars.at(-1)!.push(...splitBeat(beat, head, continued));
        remaining -= head.reduce((sum, v) => sum + durationTicks(v.duration, v.dots), 0);
        continued = true;
      }
      if (bars.at(-1)!.length === 0 && used === 0 && head.length === 0) {
        // Longer than a whole bar and cannot be split (a tuplet): it goes in as it is.
        bars.at(-1)!.push(beat);
        used += remaining;
        return;
      }
      nextBar();
    }
  };
  for (const beat of clip) place(beat);

  const lastBar = bars.length - 1;
  const last: BeatPosition = { bar: start.bar + lastBar, beat: bars[lastBar]!.length - 1 };
  const selectedBars = end.bar - start.bar + 1;
  if (bars.length >= selectedBars) for (const beat of after) place(beat);
  else {
    while (bars.length < selectedBars - 1) bars.push([]);
    bars.push([...after]);
  }
  const addedBars = Math.max(0, bars.length - selectedBars);
  if (addedBars > 0) {
    // The last new bar is filled up with rests.
    const room = capacity(bars.length - 1) - used;
    for (const { duration, dots } of fillDurations(room))
      bars.at(-1)!.push(newBeat(duration, dots));
  }
  return { bars, first: { bar: start.bar, beat: before.length }, last, addedBars };
}

/** How many bars {@link replaceSelectionWithClip} would add, without changing anything. */
export function barsAddedByPaste(
  score: Score,
  target: { track: number; voice: number },
  selection: Selection,
  clip: readonly (readonly Beat[])[],
): number {
  const staff = score.tracks[target.track]?.staves[0];
  const [start, end] = selectionRange(selection);
  if (
    !staff?.bars[start.bar] ||
    !staff.bars[end.bar] ||
    !staff.bars[start.bar]!.voices[target.voice]
  )
    return 0;
  const copies = clip.flat().map((beat) => cloneBeat(beat));
  return copies.length === 0
    ? 0
    : flowLayout(score, staff, target.voice, selection, copies).addedBars;
}

/**
 * Replaces the selected beats of one voice with the clip's beats (#228): the selection is
 * removed and the clip goes in where it started. The music flows over the bar lines (the
 * clip's own bar lines are not kept): each bar is filled to its length, a note crossing a bar
 * line is split into tied notes, and a tuplet that would cross starts in the next bar.
 *
 * - A clip shorter than the selection leaves the bar short; a bar left with nothing gets its
 *   rest back. Nothing is filled up.
 * - A longer clip gets empty bars (every track, the time signature of the selection's last
 *   bar) inserted after the selection, so the bars after it are never written over; the rest
 *   of the selection's last bar follows the clip, and the last new bar is filled with rests.
 *
 * The clip's beats are placed as they are (pass fresh copies). The score is changed in place,
 * as every editor command does (undo snapshots alphaTab's objects); `selection` and the clip's
 * lists are not changed. Returns null, changing nothing, when there is nothing to paste or the
 * selection is outside the track.
 */
export function replaceSelectionWithClip(
  score: Score,
  target: { track: number; voice: number },
  selection: Selection,
  clip: readonly (readonly Beat[])[],
): ReplacedRange | null {
  const beats = clip.flat();
  const staff = score.tracks[target.track]?.staves[0];
  const [start, end] = selectionRange(selection);
  if (beats.length === 0 || !staff?.bars[start.bar] || !staff.bars[end.bar]) return null;

  ensureVoices(staff, target.voice + 1);
  const layout = flowLayout(score, staff, target.voice, selection, beats);
  for (let i = 0; i < layout.addedBars; i++) insertMasterBar(score, end.bar + 1 + i, end.bar);
  layout.bars.forEach((content, offset) => {
    const bar = start.bar + offset;
    const voice = staff.bars[bar]!.voices[target.voice]!;
    voice.beats.splice(
      0,
      voice.beats.length,
      ...(content.length > 0 ? content : placeholderBeats(score.masterBars[bar]!, target.voice)),
    );
  });
  return { first: layout.first, last: layout.last, addedBars: layout.addedBars };
}

export function trackKind(track: Track): TrackKind {
  const staff = track.staves[0]!;
  if (staff.isPercussion || track.isPercussion) return "drums";
  return isStringed(staff) ? "stringed" : "pitched";
}

/** What the note under the cursor sounds like, for the status line and views. */
export interface NoteInfo {
  string: number | null;
  fret: number | null;
  /** MIDI pitch; for drums, the drum sound (articulation). */
  pitch: number;
  tied: boolean;
}

export interface BeatInfo {
  duration: Duration;
  dots: number;
  tuplet: Tuplet;
  /** A rest (no notes), including the placeholder of an empty bar. */
  rest: boolean;
  notes: NoteInfo[];
}

/** The effects at the cursor (or on the selection), for the toolbar and menus. */
export interface EffectsInfo {
  /** Note effects of the note under the cursor (null: no note there). */
  note: Record<NoteEffectId, number> | null;
  /** Beat effects of the cursor's beat (null: no notes there). */
  beat: Record<BeatEffectId, number> | null;
  bend: CurvePoint[] | null;
  whammy: CurvePoint[] | null;
  /** How the cursor's beat is a grace note (alphaTab's GraceType; 0 = not). */
  grace: number;
  /** Free text on the cursor's beat. */
  text: string | null;
  chord: ChordSpec | null;
}

export interface HistoryExtra {
  cursor: Cursor;
  selection: Selection | null;
}

/**
 * What the editor needs from a shared editing session (Practice together): it sees every edit as
 * the operations it made, takes over undo and redo (each player only undoes their own edits) and
 * tells the editor where things moved when other players' edits arrive.
 */
export interface EditObserver {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  /** Called before an edit with the objects it will change; the result goes to `end`. */
  begin(targets: Iterable<object>): unknown;
  /** Called after an edit (the model is finished): records and sends its operations. */
  end(
    token: unknown,
    targets: Iterable<object>,
    label: string,
    view: { before: HistoryExtra; after: HistoryExtra },
  ): void;
  /** Takes back this player's last edit; null when there is none (or it cannot be taken back). */
  undo(): { label: string; view: HistoryExtra } | null;
  redo(): { label: string; view: HistoryExtra } | null;
  /** The stable id of a beat or track, and the object an id names now. */
  idOf(part: Beat | Track): string | undefined;
  find(uid: string): Beat | Track | undefined;
}

export type EditorChange = "model" | "cursor";

/**
 * An empty voice's stand-in: an invisible beat, or the rest filling an empty bar. A lone
 * shorter rest (from Insert rest, say) is music already written, not a stand-in, so the
 * palette shows its value and a new note value changes it, like any other rest (#230).
 */
function isPlaceholder(beat: Beat): boolean {
  if (beat.isEmpty) return true;
  if (beat.notes.length > 0 || beat.voice.beats.length !== 1) return false;
  return beatTicks(beat) >= barCapacity(beat.voice.bar.masterBar) - BAR_TOLERANCE;
}

/** Which note of a chord is "under the cursor" on a pitched or drum track. */
/** A note's pitch, or a drum note's number as Guitar Pro shows it (92, not the 46 it plays). */
const pitchOf = (note: Note): number => (note.isPercussion ? drumNumber(note) : note.realValue);

const graceText = (type: model.GraceType) =>
  type === GraceType.OnBeat ? "Grace note on the beat" : "Grace note before the beat";

/** Changes a tab note's fret; a natural harmonic moves along (it rings at the fret played). */
function setNoteFret(note: Note, fret: number) {
  note.fret = fret;
  if (note.harmonicType === model.HarmonicType.Natural) note.harmonicValue = harmonicValue(fret);
}

/** A palette button's state: set on every target, on some, or on none (#53). */
export type ToggleState = "on" | "off" | "mixed";

export function stateOf(flags: readonly boolean[]): ToggleState {
  if (flags.length === 0 || flags.every((f) => !f)) return "off";
  return flags.every(Boolean) ? "on" : "mixed";
}

/** A new note at the same place (string and fret, pitch or drum sound), without effects. */
function plainNote(source: Note): Note {
  const note = new model.Note();
  if (source.isStringed) {
    note.string = source.string;
    note.fret = source.fret;
  } else if (source.isPercussion) {
    note.percussionArticulation = source.percussionArticulation;
  } else {
    note.octave = source.octave;
    note.tone = source.tone;
  }
  return note;
}

/** Edits that are counted under their own name (docs/analytics.md); every other edit is `edit`. */
const EDIT_EVENTS: Record<string, TrackedEvent> = {
  Transpose: "transpose",
  Paste: "copy_paste",
  "Add chord": "chord_insert",
  "Change chord": "chord_insert",
};

export class ScoreEditor {
  readonly score: Score;
  private readonly history = new History<HistoryExtra>();
  /** Set while a shared editing session is live: see {@link EditObserver}. */
  private _observer: EditObserver | null = null;
  /** The music changed in a way the history does not show (other players' edits, a session's edits). */
  private dirty = false;
  /** In a session: the player's own edits not taken back, and how many there were when saved. */
  private sharedEdits = 0;
  private savedShared = 0;
  /**
   * The history state that is on disk (null: the state the song was opened in; undefined:
   * never saved, see `markUnsaved`).
   */
  private savedAt: ReturnType<History<HistoryExtra>["undo"]> | undefined = null;
  private readonly listeners = new Set<(change: EditorChange) => void>();
  private _cursor: Cursor;
  private _selection: Selection | null = null;
  /**
   * The selection (by identity) the player made on purpose: Shift with arrows, a click or drag,
   * select all. Another way to a selection (paste, undo, copy bar) is a new object, so it does
   * not count; edits and cursor moves that keep the selection reset this.
   */
  private _rangeIntent: Selection | null = null;
  /** Length given to notes typed into an empty bar. */
  private _entryDuration: Duration = D.Quarter;
  /** The first digit of a possible two-digit fret. */
  private pendingDigit: { digit: number; at: number; key: string } | null = null;
  /** Digits typed so far of a drum number on a drum track ("4", then "6" = 46). */
  private pendingDrum: { text: string; at: number; key: string } | null = null;
  /** After R: the next drum number typed replaces the drum under the cursor. */
  private replacingDrum = false;
  /** Increases with every change to the music (edits, undo, redo). */
  private _revision = 0;
  /** Spoken feedback for the last command ("Fret 5 on string 3"). */
  private _message = "";
  /** Increases with every change (music, cursor, selection): for React. */
  private _version = 0;

  /** Shared by every open song's editor, so music can be copied between tabs (#228). */
  private readonly sharedClipboard: EditorClipboard;

  constructor(score: Score, track = 0, clipboard: EditorClipboard = sharedClipboard) {
    this.score = score;
    this.sharedClipboard = clipboard;
    this._cursor = { track, voice: 0, bar: 0, beat: 0, string: 1, pitch: null, line: null };
    this._cursor.string = this.defaultString();
  }

  // --- State -----------------------------------------------------------------

  get cursor(): Readonly<Cursor> {
    return this._cursor;
  }

  get selection(): Readonly<Selection> | null {
    return this._selection;
  }

  /**
   * A range of beats the player selected on purpose and that is still current. What others see
   * of this player's selection: a selection that an edit, paste or undo left behind is not one.
   */
  get rangeSelected(): boolean {
    return this._selection !== null && this._selection === this._rangeIntent;
  }

  get revision(): number {
    return this._revision;
  }

  get message(): string {
    return this._message;
  }

  get version(): number {
    return this._version;
  }

  get entryDuration(): Duration {
    return this._entryDuration;
  }

  get canUndo() {
    return this._observer ? this._observer.canUndo : this.history.canUndo;
  }

  get canRedo() {
    return this._observer ? this._observer.canRedo : this.history.canRedo;
  }

  get undoLabel() {
    return this._observer ? this._observer.undoLabel : this.history.undoLabel;
  }

  get redoLabel() {
    return this._observer ? this._observer.redoLabel : this.history.redoLabel;
  }

  /**
   * Whether the music differs from the last saved (or opened) state. Undoing
   * back to that state makes it false again; undoing past a save makes it true.
   */
  get edited(): boolean {
    return this.history.top !== this.savedAt || this.dirty || this.sharedEdits !== this.savedShared;
  }

  /** Marks the current music as saved: `edited` is false until the next change. */
  markSaved() {
    this.savedAt = this.history.top;
    this.savedShared = this.sharedEdits;
    this.dirty = false;
    this.emit("cursor");
  }

  /** Whether a shared editing session is watching this editor. */
  get observer(): EditObserver | null {
    return this._observer;
  }

  /**
   * A shared editing session starts or stops watching the editor. Undo then works on the
   * session's own history (or the ordinary one again), so the snapshots recorded before cannot be
   * restored any more: they would rewind other players' edits. Whether the music has unsaved
   * changes is kept.
   */
  setObserver(observer: EditObserver | null) {
    if (observer === this._observer) return;
    const wasEdited = this.edited;
    this._observer = observer;
    this.history.clear();
    this.savedAt = null;
    this.sharedEdits = 0;
    this.savedShared = 0;
    this.dirty = wasEdited;
    this.emit("cursor");
  }

  /**
   * Marks a song that exists only in memory, such as an audio transcription: `edited` is
   * true until the first save, even after undoing every change.
   */
  markUnsaved() {
    this.savedAt = undefined;
    this.emit("cursor");
  }

  get hasClipboard(): boolean {
    return this.clipboard !== null;
  }

  private get clipboard() {
    return this.sharedClipboard.get();
  }

  get track(): Track {
    return this.score.tracks[this._cursor.track]!;
  }

  get staff(): Staff {
    return this.track.staves[0]!;
  }

  get kind(): TrackKind {
    return trackKind(this.track);
  }

  get stringCount(): number {
    return isStringed(this.staff) ? tuningOf(this.staff).length : 0;
  }

  /**
   * Called with the sounding pitch of every note entered or changed on a pitched track (fret,
   * keyboard, staff or typed digit), so the app can preview it (#90). Not set: silent.
   */
  private noteEntered: ((pitch: number) => void) | null = null;

  /** Sets (or, with null, clears) the listener of {@link noteEntered}. */
  onNoteEntered(listener: ((pitch: number) => void) | null) {
    this.noteEntered = listener;
  }

  subscribe = (listener: (change: EditorChange) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(change: EditorChange) {
    this._version++;
    for (const listener of this.listeners) listener(change);
  }

  private bar(index = this._cursor.bar): Bar {
    return this.staff.bars[index]!;
  }

  /** The voice at the cursor, or null where voice 2 has not been written yet. */
  private voice(bar = this._cursor.bar, voice = this._cursor.voice): Voice | null {
    return this.bar(bar).voices[voice] ?? null;
  }

  private beatAt(position: BeatPosition = this._cursor): Beat | null {
    return this.voice(position.bar)?.beats[position.beat] ?? null;
  }

  private beatCount(bar: number): number {
    return this.voice(bar)?.beats.length ?? 1;
  }

  /** The beat under the cursor, as plain data. */
  get beatInfo(): BeatInfo {
    const beat = this.beatAt();
    if (!beat || isPlaceholder(beat)) {
      // Nothing written yet: show the value the next note will get.
      return { duration: this._entryDuration, dots: 0, tuplet: NO_TUPLET, rest: true, notes: [] };
    }
    return {
      duration: beat.duration,
      dots: beat.dots,
      tuplet: beat.hasTuplet
        ? { numerator: beat.tupletNumerator, denominator: beat.tupletDenominator }
        : NO_TUPLET,
      rest: beat.notes.length === 0,
      notes: beat.notes.map((note) => ({
        string: note.isStringed ? note.string : null,
        fret: note.isStringed ? note.fret : null,
        pitch: pitchOf(note),
        tied: note.isTieDestination,
      })),
    };
  }

  /**
   * The beat the cursor is on, for drawing it. Where voice 2 hasn't been
   * written yet, the bar's first beat stands in.
   */
  cursorBeat(): Beat | null {
    return this.beatAt() ?? this.bar().voices[0]?.beats[0] ?? null;
  }

  /** The note under the cursor, if any. */
  cursorNote(): Note | null {
    return this.noteAtCursor();
  }

  /**
   * Drums: the line of the drum tab the cursor is on: the picked line, else that of the hit under
   * the cursor (the cursor stands on a drum by its pitch); null on other tracks or an empty spot.
   */
  cursorDrumLine(): number | null {
    if (this.kind !== "drums") return null;
    if (this._cursor.line !== null) return this._cursor.line;
    const note = this.noteAtCursor();
    return note ? this.lineOfDrum(note) : null;
  }

  /** The selected beats, in order (empty without a selection). */
  selectedBeatList(): Beat[] {
    return this._selection ? this.selectedBeats() : [];
  }

  /** The note the cursor is on: on its string (tab) or the selected pitch. */
  private noteAtCursor(beat: Beat | null = this.beatAt()): Note | null {
    if (!beat) return null;
    if (this.kind === "stringed") return beat.getNoteOnString(this._cursor.string);
    const { pitch, line } = this._cursor;
    if (this.kind === "drums" && line !== null) return this.drumOnLine(beat, line);
    return beat.notes.find((note) => pitchOf(note) === pitch) ?? null;
  }

  /** Drums: the hit of a beat on a line of the drum tab (1 = bottom). */
  private drumOnLine(beat: Beat, line: number): Note | null {
    const lines = placeDrums(beat.notes);
    return beat.notes.find((note) => lines.get(note) === line) ?? null;
  }

  /** Drums: the line a hit sits on in the drum tab. */
  private lineOfDrum(note: Note): number {
    return placeDrums(note.beat.notes).get(note) ?? drumLine(note) ?? drumTabString(pitchOf(note));
  }

  /** Drums: the drum sound under the cursor (none on an empty line), for the drum pads. */
  get cursorDrum(): number | null {
    const note = this.kind === "drums" ? this.noteAtCursor() : null;
    return note ? pitchOf(note) : null;
  }

  // --- Cursor and selection ------------------------------------------------

  private defaultString(): number {
    // Start on the top line of the tab (the highest string), as Guitar Pro does.
    return Math.max(1, this.stringCount);
  }

  /** Keeps the cursor inside the song after tracks, bars or beats change. */
  private clamp() {
    const c = this._cursor;
    c.track = Math.min(Math.max(0, c.track), this.score.tracks.length - 1);
    c.voice = Math.min(Math.max(0, c.voice), MAX_VOICES - 1);
    c.bar = Math.min(Math.max(0, c.bar), this.staff.bars.length - 1);
    c.beat = Math.min(Math.max(0, c.beat), this.beatCount(c.bar) - 1);
    const strings = this.stringCount;
    c.string = strings > 0 ? Math.min(Math.max(1, c.string), strings) : 1;
    if (this._selection) {
      const inside = (p: BeatPosition) =>
        p.bar < this.staff.bars.length && p.beat < this.beatCount(p.bar);
      if (!inside(this._selection.anchor) || !inside(this._selection.head)) this._selection = null;
    }
  }

  private moved(message = this.describeCursor()) {
    this.pendingDigit = null;
    this.pendingDrum = null;
    this._message = message;
    this.emit("cursor");
  }

  /** Shows another track (the editor always works on the shown track). */
  setTrack(index: number) {
    if (index === this._cursor.track || !this.score.tracks[index]) return;
    this._cursor = { ...this._cursor, track: index, voice: 0, pitch: null, line: null };
    this._cursor.string = this.defaultString();
    this._selection = null;
    this.clamp();
    this.moved();
  }

  /** Puts the cursor on a beat (e.g. a click in the score). Shift extends the selection. */
  setCursorTo(
    target: {
      bar: number;
      beat: number;
      voice?: number;
      note?: Note | null;
      /**
       * The line of the tab that was clicked (1 = bottom, also the string of a stringed track),
       * when no note was.
       */
      line?: number | null;
    },
    extend = false,
  ) {
    const from: BeatPosition = { bar: this._cursor.bar, beat: this._cursor.beat };
    this._cursor.bar = target.bar;
    this._cursor.beat = target.beat;
    if (target.voice !== undefined) this._cursor.voice = target.voice;
    const note = target.note;
    const line = this.kind === "drums" && !note ? (target.line ?? null) : null;
    // A click on a string line of a guitar tab, where no note was hit (#228).
    if (this.kind === "stringed" && !note && target.line != null) this._cursor.string = target.line;
    if (note?.isStringed) this._cursor.string = note.string;
    else if (note) {
      this._cursor.pitch = pitchOf(note);
      if (this.kind === "drums") this._cursor.line = this.lineOfDrum(note);
    } else if (line !== null) this._cursor.line = line;
    this.clamp();
    if (line !== null) {
      // An empty line too (#228): the next drum number typed is written on it.
      const onLine = this.noteAtCursor();
      this._cursor.pitch = onLine ? pitchOf(onLine) : null;
    }
    this.updateSelection(extend, from);
    this.moved();
  }

  private updateSelection(extend: boolean, from: BeatPosition) {
    const head = { bar: this._cursor.bar, beat: this._cursor.beat };
    if (!extend) {
      this._selection = null;
      return;
    }
    const anchor = this._selection?.anchor ?? from;
    this._selection = comparePositions(anchor, head) === 0 ? null : { anchor, head };
    this._rangeIntent = this._selection;
  }

  /**
   * Moves to the next or previous beat. Past the last beat, it adds a beat
   * (when the bar still has room) or a new bar at the end of the song (even when the last bar
   * is empty, as in Guitar Pro), so music can be typed without reaching for the mouse.
   */
  moveBeat(step: 1 | -1, extend = false) {
    const from: BeatPosition = { bar: this._cursor.bar, beat: this._cursor.beat };
    const c = this._cursor;
    if (step < 0) {
      if (c.beat > 0) c.beat--;
      else if (c.bar > 0) {
        c.bar--;
        c.beat = this.beatCount(c.bar) - 1;
      }
    } else if (c.beat < this.beatCount(c.bar) - 1) {
      c.beat++;
    } else if (!extend && this.canGrowBar()) {
      this.addBeatAfterCursor();
      return;
    } else if (c.bar < this.staff.bars.length - 1) {
      c.bar++;
      c.beat = 0;
    } else if (!extend) {
      // Like Guitar Pro: past the last beat of the last bar, a new bar opens.
      this.addBarAtEnd();
      return;
    }
    this.updateSelection(extend, from);
    this.moved();
  }

  moveBar(step: 1 | -1, extend = false) {
    const from: BeatPosition = { bar: this._cursor.bar, beat: this._cursor.beat };
    const c = this._cursor;
    const target = c.bar + step;
    if (target >= 0 && target < this.staff.bars.length) {
      c.bar = target;
      c.beat = extend && step > 0 ? this.beatCount(target) - 1 : 0;
    } else if (step < 0) {
      c.beat = 0;
    }
    this.updateSelection(extend, from);
    this.moved();
  }

  /** Up and down: the string (tab), or the next higher or lower note of the chord. */
  moveString(step: 1 | -1) {
    this._rangeIntent = null;
    if (this.kind === "stringed") {
      // Up the screen is a higher string, which alphaTab numbers higher.
      this._cursor.string = Math.min(this.stringCount, Math.max(1, this._cursor.string + step));
    } else if (this.kind === "drums") {
      this.moveDrumLine(step);
      return;
    } else {
      const pitches = this.beatInfo.notes.map((n) => n.pitch).sort((a, b) => a - b);
      if (pitches.length > 0) {
        const index = this._cursor.pitch === null ? -1 : pitches.indexOf(this._cursor.pitch);
        const next = index < 0 ? (step > 0 ? 0 : pitches.length - 1) : index + step;
        this._cursor.pitch = pitches[Math.min(pitches.length - 1, Math.max(0, next))]!;
      }
    }
    this.moved();
  }

  /** Alt+Up/Down on a drum: moves it to the line above or below in the drum tab (#53). */
  private moveDrumToLine(step: 1 | -1) {
    const beat = this.beatAt();
    const note = this.noteAtCursor();
    if (!beat || !note) return;
    const now = placeDrums(beat.notes).get(note) ?? drumLine(note) ?? 1;
    const line = now + step;
    if (line < 1 || line > DRUM_TAB_LINES) {
      this.announce(step > 0 ? "Already on the top line" : "Already on the bottom line");
      return;
    }
    this.run(
      "Move drum to another line",
      this.cursorTargets,
      () => {
        const target = this.noteAtCursor();
        if (target) setDrumLine(target, line);
        // Another hit may hold the line: follow this hit to where it really ended up.
        this._cursor.line = target ? this.lineOfDrum(target) : line;
      },
      `${drumNumberName(pitchOf(note))} on line ${DRUM_TAB_LINES + 1 - line} of the drum tab`,
    );
  }

  /**
   * Drums: Up and Down move over every line of the drum tab, written on or not (#178); past
   * the top or bottom line they go to the other voice.
   */
  private moveDrumLine(step: 1 | -1) {
    const here =
      this._cursor.line ??
      (() => {
        const note = this.noteAtCursor();
        return note ? this.lineOfDrum(note) : null;
      })();
    // Not on a line yet: the beat's top (Up) or bottom (Down) drum, or the top or bottom line.
    const beat = this.beatAt();
    const written = beat ? [...placeDrums(beat.notes).values()] : [];
    const start = written.length > 0 ? (step > 0 ? Math.max : Math.min)(...written) : null;
    const next = here !== null ? here + step : (start ?? (step > 0 ? DRUM_TAB_LINES : 1));
    if (next >= 1 && next <= DRUM_TAB_LINES) {
      this.putCursorOnLine(next);
      return;
    }
    const other = this._cursor.voice === 0 ? 1 : 0;
    const otherVoice = this.staff.bars[this._cursor.bar]?.voices[other];
    if (!otherVoice || otherVoice.isEmpty) {
      this.moved();
      return;
    }
    this.switchVoice(other);
    this.putCursorOnLine(step > 0 ? 1 : DRUM_TAB_LINES);
  }

  /** Drums: puts the cursor on a line of the drum tab. */
  private putCursorOnLine(line: number) {
    this._cursor.line = line;
    const note = this.noteAtCursor();
    this._cursor.pitch = note ? pitchOf(note) : null;
    this.moved();
  }

  /** R: the next drum number typed replaces the drum under the cursor. */
  startDrumReplace() {
    if (this.kind !== "drums") return;
    const note = this.noteAtCursor();
    if (!note) {
      this.announce("No drum at the cursor to replace");
      return;
    }
    this.replacingDrum = true;
    this.announce(`Replace ${drumNumberName(pitchOf(note))}: type the new drum number`);
  }

  /** Whether a drum note is the drum `sound` (also an articulation of the track's own kit for it). */
  private isDrum(note: Note, sound: number): boolean {
    if (pitchOf(note) === sound) return true;
    const kit = this.track.percussionArticulations;
    return kit.length > 0 && note.percussionArticulation === kitIndexOf(kit, sound);
  }

  /** Puts another drum in place of the one under the cursor. */
  replaceDrum(sound: number) {
    this.replacingDrum = false;
    const note = this.noteAtCursor();
    if (this.kind !== "drums" || !note) {
      this.enterDrum(sound);
      return;
    }
    const old = pitchOf(note);
    if (old === sound) return;
    if (this.beatAt()?.notes.some((n) => this.isDrum(n, sound))) {
      this.announce(`${drumNumberName(sound)} is already on this beat`);
      return;
    }
    this.run(
      "Replace note",
      this.drumNoteTargets,
      () => {
        const target = this.noteAtCursor()!;
        // The new drum stays on the line of the one it replaces, whatever its usual line is.
        const line = this.lineOfDrum(target);
        target.percussionArticulation = drumValueFor(this.track, sound);
        setDrumLine(target, line);
        this._cursor.pitch = sound;
        this._cursor.line = this.lineOfDrum(target);
      },
      `${drumNumberName(old)} replaced by ${drumNumberName(sound)}`,
    );
  }

  /** Puts the cursor on a string (1 = lowest), e.g. from a fretboard click. */
  setString(string: number) {
    if (this.kind !== "stringed") return;
    this._rangeIntent = null;
    this._cursor.string = Math.min(this.stringCount, Math.max(1, string));
    this.moved();
  }

  /**
   * Keeps the cursor on a track that moved (call inside {@link run}, so undo
   * and redo put it back too).
   */
  placeCursorOnTrack(index: number) {
    if (!this.score.tracks[index]) return;
    if (index !== this._cursor.track) {
      this._cursor = { ...this._cursor, track: index, voice: 0, pitch: null, line: null };
      this._cursor.string = this.defaultString();
      this._selection = null;
    }
  }

  switchVoice(voice: number) {
    if (voice === this._cursor.voice || voice < 0 || voice >= MAX_VOICES) return;
    this._cursor.voice = voice;
    this._selection = null;
    this.clamp();
    this.moved(`Voice ${voice + 1}. ${this.describeCursor()}`);
  }

  selectAll() {
    const lastBar = this.staff.bars.length - 1;
    this._selection = {
      anchor: { bar: 0, beat: 0 },
      head: { bar: lastBar, beat: this.beatCount(lastBar) - 1 },
    };
    this._rangeIntent = this._selection;
    this._cursor.bar = lastBar;
    this._cursor.beat = this.beatCount(lastBar) - 1;
    this.moved(`Selected the whole track, ${this.staff.bars.length} bars`);
  }

  /** Selects whole bars `start` to `end` (from the audio editor's time ruler). */
  selectBars(start: number, end: number) {
    const last = this.staff.bars.length - 1;
    const from = Math.min(Math.max(0, start), last);
    const to = Math.min(Math.max(from, end), last);
    this._selection = {
      anchor: { bar: from, beat: 0 },
      head: { bar: to, beat: this.beatCount(to) - 1 },
    };
    this._cursor.bar = from;
    this._cursor.beat = 0;
    this.moved(from === to ? `Selected bar ${from + 1}` : `Selected bars ${from + 1} to ${to + 1}`);
  }

  clearSelection() {
    if (!this._selection) return;
    this._selection = null;
    this.moved("Selection cleared");
  }

  /** Beats covered by the selection (or the cursor's beat), grouped by bar. */
  private selectedPositions(): BeatPosition[][] {
    const [start, end] = this._selection
      ? selectionRange(this._selection)
      : [this._cursor, this._cursor];
    const bars: BeatPosition[][] = [];
    for (let bar = start.bar; bar <= end.bar; bar++) {
      const first = bar === start.bar ? start.beat : 0;
      const last = bar === end.bar ? end.beat : this.beatCount(bar) - 1;
      const positions: BeatPosition[] = [];
      for (let beat = first; beat <= last; beat++) positions.push({ bar, beat });
      bars.push(positions);
    }
    return bars;
  }

  private selectedBeats(): Beat[] {
    return this.selectedPositions()
      .flat()
      .map((p) => this.beatAt(p))
      .filter((beat): beat is Beat => beat !== null && !beat.isEmpty);
  }

  /**
   * The bar at the cursor is not full yet, so moving right adds a beat. Rests count as written
   * music: a short bar is often filled with a run of rests first, then the notes (#228). Only an
   * invisible beat (an empty voice) does not grow; an empty bar's rest already fills it.
   */
  private canGrowBar(): boolean {
    const voice = this.voice();
    const beat = this.beatAt();
    if (!voice || !beat || beat.isEmpty) return false;
    const masterBar = this.bar().masterBar;
    return voiceTicks(voice) < masterBar.calculateDuration() - BAR_TOLERANCE;
  }

  describeCursor(): string {
    const c = this._cursor;
    const parts = [`Bar ${c.bar + 1}`, `beat ${c.beat + 1} of ${this.beatCount(c.bar)}`];
    const info = this.beatInfo;
    if (this.kind === "stringed") {
      const open = tuningOf(this.staff)[this.stringCount - c.string];
      const userString = this.stringCount - c.string + 1;
      parts.push(
        `string ${userString}${open === undefined ? "" : ` (${pitchName(open, { octave: false, spoken: true })})`}`,
      );
      const note = info.notes.find((n) => n.string === c.string);
      if (note) parts.push(`fret ${note.fret}${note.tied ? ", tied" : ""}`);
    } else if (this.kind === "drums" && c.line !== null) {
      const note = this.noteAtCursor();
      parts.push(
        `line ${DRUM_TAB_LINES + 1 - c.line} of the drum tab`,
        note ? drumNumberName(pitchOf(note)) : "empty",
      );
    } else if (c.pitch !== null && info.notes.some((n) => n.pitch === c.pitch)) {
      parts.push(
        this.kind === "drums" ? drumNumberName(c.pitch) : pitchName(c.pitch, { spoken: true }),
      );
    }
    parts.push(...this.effectNames());
    const beat = this.beatAt();
    if (!beat || isPlaceholder(beat))
      parts.push(`empty, next note ${noteValueLabel(info.duration)}`);
    else
      parts.push(
        info.rest ? `${noteValueLabel(info.duration)} rest` : noteValueLabel(info.duration),
      );
    return parts.join(", ");
  }

  // --- Editing ---------------------------------------------------------------

  /**
   * Set by the app while the score may not be changed (a Practice together guest follows the
   * host's tab). It returns true to refuse an edit, undo or redo, and says why itself. Every
   * change of the music goes through `run`, so nothing slips past it.
   */
  blocked: (() => boolean) | null = null;

  /** Set by the app to show a notice the player should not miss (a toast), e.g. #278's skipped tracks. */
  notice: ((message: string) => void) | null = null;

  /**
   * Runs an edit as one undo step: records `targets` before and after,
   * re-finishes the model and notifies listeners.
   */
  run(label: string, targets: () => Iterable<object>, apply: () => void, message = label) {
    if (this.blocked?.()) return;
    track(EDIT_EVENTS[label] ?? "edit");
    // Any edit ends a two-digit fret: its second digit must not undo this edit.
    this.pendingDigit = null;
    this.pendingDrum = null;
    const before: HistoryExtra = {
      cursor: { ...this._cursor },
      selection: this._selection ? { ...this._selection } : null,
    };
    const observer = this._observer;
    if (observer) {
      // In a session the observer keeps the undo history (of this player's edits only): the
      // snapshots of the ordinary history would rewind other players' edits.
      const token = observer.begin(targets());
      const snapshot = Snapshot.of(targets());
      try {
        apply();
      } catch (error) {
        snapshot.restore();
        throw error;
      }
      this.sharedEdits += 1;
      this.changed(message);
      observer.end(token, targets(), label, {
        before,
        after: {
          cursor: { ...this._cursor },
          selection: this._selection ? { ...this._selection } : null,
        },
      });
      return;
    }
    this.history.record(label, targets, apply, {
      before,
      after: () => ({
        cursor: { ...this._cursor },
        selection: this._selection ? { ...this._selection } : null,
      }),
    });
    this.changed(message);
  }

  /**
   * Applies other players' operations (`apply` changes the model), then keeps this player's
   * cursor and selection on the beats they were on, wherever those moved.
   */
  applyRemote(apply: () => void) {
    const observer = this._observer;
    const ids = (positions: BeatPosition[]) =>
      positions.map((p) => {
        const beat = this.beatAt(p);
        return beat && observer ? observer.idOf(beat) : undefined;
      });
    const trackId = observer?.idOf(this.track);
    const [cursorId, anchorId, headId] = ids([
      this._cursor,
      ...(this._selection ? [this._selection.anchor, this._selection.head] : []),
    ]);
    apply();
    this._rangeIntent = null;
    refinish(this.score);
    this._revision++;
    // Edits replayed to a guest that is still joining are not the guest's unsaved changes.
    if (observer) this.dirty = true;
    this.pendingDigit = null;
    this.pendingDrum = null;
    const track = trackId ? (observer?.find(trackId) as Track | undefined) : undefined;
    if (track && track.index >= 0) this._cursor.track = track.index;
    const position = (uid: string | undefined): BeatPosition | null => {
      const beat = uid ? (observer?.find(uid) as Beat | undefined) : undefined;
      return beat?.voice?.bar && this.score.tracks.includes(beat.voice.bar.staff.track)
        ? { bar: beat.voice.bar.index, beat: beat.index }
        : null;
    };
    const cursor = position(cursorId);
    if (cursor) {
      this._cursor.bar = cursor.bar;
      this._cursor.beat = cursor.beat;
    }
    if (this._selection) {
      const anchor = position(anchorId);
      const head = position(headId);
      this._selection = anchor && head ? { anchor, head } : null;
    }
    this.clamp();
    this._message = "";
    this.emit("model");
  }

  private changed(message: string) {
    // Whatever selection is left after an edit, undo or redo was not made on purpose.
    this._rangeIntent = null;
    refinish(this.score);
    this._revision++;
    this.clamp();
    this._message = message;
    this.emit("model");
  }

  undo() {
    if (this.blocked?.()) return;
    if (this._observer) return this.undoShared(this._observer.undo(), "Undo");
    const entry = this.history.undo();
    if (!entry) return;
    track("undo");
    this.pendingDigit = null;
    this.pendingDrum = null;
    this._cursor = { ...entry.extra.before.cursor };
    this._selection = entry.extra.before.selection;
    this.changed(`Undo ${entry.label}`);
  }

  redo() {
    if (this.blocked?.()) return;
    if (this._observer) return this.undoShared(this._observer.redo(), "Redo");
    const entry = this.history.redo();
    if (!entry) return;
    track("redo");
    this.pendingDigit = null;
    this.pendingDrum = null;
    this._cursor = { ...entry.extra.after.cursor };
    this._selection = entry.extra.after.selection;
    this.changed(`Redo ${entry.label}`);
  }

  /** The editor's part of an undo or redo done by the shared session (it has changed the model). */
  private undoShared(result: { label: string; view: HistoryExtra } | null, verb: "Undo" | "Redo") {
    if (!result) return;
    this.sharedEdits += verb === "Undo" ? -1 : 1;
    track(verb === "Undo" ? "undo" : "redo");
    this.pendingDigit = null;
    this.pendingDrum = null;
    this._cursor = { ...result.view.cursor };
    this._selection = result.view.selection;
    this.changed(`${verb} ${result.label}`);
  }

  /** Snapshot targets: the cursor's bar, or the whole staff when voices must be added. */
  private cursorTargets = (): Iterable<object> =>
    this._cursor.voice < this.bar().voices.length
      ? [...barContent(this.bar()), ...this.barRepeatPartners()]
      : staffContent(this.staff);

  /**
   * A drum track itself, for edits that may add a drum to its kit (#229): other undo steps
   * record the track too, so its kit must be recorded wherever it can grow.
   */
  private kitTargets = (): object[] => (this.kind === "drums" ? [this.track] : []);

  private drumNoteTargets = () => [...this.cursorTargets(), ...this.kitTargets()];

  private selectionTargets = () => {
    const bars = this.selectedPositions().map((positions) => positions[0]!.bar);
    return bars.flatMap((bar) => [...barContent(this.bar(bar))]);
  };

  /**
   * The beat under the cursor, creating voice 2 if needed (call inside an edit). Writing into a
   * bar with a repeat sign takes the sign off (#272).
   */
  private writableBeat(): Beat {
    ensureVoices(this.staff, this._cursor.voice + 1);
    this.clearBarRepeatAtCursor();
    return this.beatAt()!;
  }

  /**
   * Prepares a rest or empty beat for its first note. In an empty bar the
   * note gets the current note value instead of the whole-bar rest's.
   */
  private prepareForNote(beat: Beat) {
    if (isPlaceholder(beat)) {
      beat.duration = this._entryDuration;
      beat.dots = 0;
      beat.tupletNumerator = 1;
      beat.tupletDenominator = 1;
    }
    beat.isEmpty = false;
  }

  /** Types a digit on a tab track: a fret, or the second digit of one ("1", "2" = 12). */
  typeDigit(digit: number, now = Date.now()) {
    if (this.kind === "drums") {
      this.typeDrumDigit(digit, now);
      return;
    }
    if (this.kind !== "stringed") return;
    const c = this._cursor;
    const key = `${c.track}:${c.voice}:${c.bar}:${c.beat}:${c.string}`;
    const pending = this.pendingDigit;
    const fret =
      pending && pending.key === key && now - pending.at < TWO_DIGIT_MS
        ? pending.digit * 10 + digit
        : null;
    if (fret !== null && fret <= MAX_FRET) {
      // Replace the first digit's edit with the combined fret: one undo step.
      if (this._observer) {
        if (this._observer.undo()) this.sharedEdits -= 1;
      } else this.history.undo();
      this.pendingDigit = null;
      this.pendingDrum = null;
      this.setFret(fret);
      return;
    }
    this.setFret(digit);
    this.pendingDigit = { digit, at: now, key };
  }

  /**
   * Types a drum number on a drum track, e.g. "4" then "6" for 46, the open
   * hi-hat (the General MIDI numbers of Guitar Pro's drum kit). Digits typed
   * within a moment of each other form one number; as soon as it is a known
   * drum it is entered. A number already on the beat is removed again; on a
   * line that holds another drum it replaces that drum (again and again: the
   * cursor stays on the drum just written); on an empty line it is added to the
   * beat, so two drums can sound together.
   */
  private typeDrumDigit(digit: number, now: number) {
    const c = this._cursor;
    const key = `${c.track}:${c.voice}:${c.bar}:${c.beat}`;
    const pending = this.pendingDrum;
    const continued = pending && pending.key === key && now - pending.at < DRUM_DIGITS_MS;
    const text = continued && pending.text.length < 3 ? pending.text + digit : String(digit);
    const sound = Number(text);
    if (DRUM_MIDI_MAP[sound] !== undefined) {
      this.pendingDrum = null;
      if (this.replacingDrum) this.replaceDrum(sound);
      else this.toggleDrum(sound);
      return;
    }
    if (text.length >= 3) {
      this.pendingDrum = null;
      this.announce(`No drum sound ${sound}`);
      return;
    }
    this.announce(`Drum number ${text}…`); // (clears the pending number: set it after)
    this.pendingDrum = { text, at: now, key };
  }

  /**
   * Adds a drum sound to the cursor's beat, or removes it when it is already there.
   * On a line that holds another drum it replaces that drum instead (#228).
   */
  toggleDrum(sound: number) {
    const beat = this.beatAt();
    const line = this._cursor.line;
    // Whatever put the cursor on the line (Up/Down, a click, or the drum typed just before), the
    // drum it sits on is the one replaced, every time: the cursor follows each new drum, so
    // typing number after number keeps changing that one drum (#228). A second drum goes on the
    // beat from an empty line.
    const onLine = beat && line !== null ? this.drumOnLine(beat, line) : null;
    if (this.kind === "drums" && onLine && !this.isDrum(onLine, sound)) {
      this.replaceDrum(sound);
      return;
    }
    const existing = beat?.notes.find((note) => pitchOf(note) === sound);
    if (!existing) {
      this.enterDrum(sound);
      return;
    }
    this.run(
      "Remove note",
      this.cursorTargets,
      () => {
        const beat = this.writableBeat();
        const note = beat.notes.find((n) => pitchOf(n) === sound);
        if (note) {
          this._cursor.line = this.lineOfDrum(note);
          beat.removeNote(note);
        }
        this._cursor.pitch = null;
      },
      `${drumNumberName(sound)} removed`,
    );
  }

  /**
   * Fills the bar at the cursor (or every selected bar) with rests of the
   * selected note value, e.g. 1/32: the skeleton of a groove, to fill in by
   * typing drum numbers. Works on the cursor's voice.
   */
  fillWithRests() {
    const duration = this.beatInfo.duration;
    const [start, end] = this._selection
      ? selectionRange(this._selection)
      : [this._cursor, this._cursor];
    const voiceIndex = this._cursor.voice;
    const from = start.bar;
    const to = end.bar;
    const bars = to - from + 1;
    this.editBars(
      "Fill with rests",
      { from, to },
      () => {
        for (let index = from; index <= to; index++) {
          const voice = this.staff.bars[index]?.voices[voiceIndex];
          if (!voice) continue;
          const barTicks = this.score.masterBars[index]!.calculateDuration();
          voice.beats = [];
          for (const rest of restsFor(barTicks, duration)) {
            voice.addBeat(newBeat(rest.duration, rest.dots));
          }
        }
        this._cursor.bar = from;
        this._cursor.beat = 0;
        this._cursor.pitch = null;
        this._selection = null;
      },
      `${bars === 1 ? "Bar" : `${bars} bars`} filled with ${noteValueLabel(duration)} rests`,
    );
  }

  /** Writes a fret on the cursor's string (tab tracks). */
  setFret(fret: number) {
    if (this.kind !== "stringed" || fret < 0 || fret > MAX_FRET) return;
    const existing = this.noteAtCursor();
    this.noteEntered?.(this.openPitch(this._cursor.string) + fret);
    // The same fret again (the first click of a double-click delete) changes nothing.
    if (existing && existing.fret === fret && !existing.isTieDestination) return;
    this.run(
      existing ? "Change note" : "Add note",
      this.cursorTargets,
      () => {
        const beat = this.writableBeat();
        this.prepareForNote(beat);
        const note = beat.getNoteOnString(this._cursor.string);
        if (note) {
          setNoteFret(note, fret);
          note.isTieDestination = false;
        } else {
          const added = new model.Note();
          added.string = this._cursor.string;
          added.fret = fret;
          beat.addNote(added);
        }
      },
      `Fret ${fret} on string ${this.stringCount - this._cursor.string + 1}`,
    );
  }

  /** The pitch a letter (A–G) means here: near the note at the cursor or the one before. */
  private nearbyPitch(): number {
    const beat = this.beatAt();
    // The fretted pitch: a harmonic sounds higher than the note it is played on.
    const fretted = (note: Note) => note.calculateRealValue(true, false);
    const current = this.noteAtCursor(beat);
    if (current) return fretted(current);
    for (let b: Beat | null = beat?.previousBeat ?? null; b; b = b.previousBeat) {
      if (b.notes.length > 0 && !b.notes[0]!.isPercussion) return fretted(b.notes[0]!);
    }
    if (this.kind === "stringed") {
      const tuning = tuningOf(this.staff);
      return tuning[this.stringCount - this._cursor.string]! + this.staff.capo + 5;
    }
    return 60; // middle C
  }

  /**
   * Enters a pitch from its letter name, in the octave nearest the music
   * around it, with the bar's key signature applied (F is F sharp in G major).
   */
  enterLetter(letter: string) {
    const natural = pitchFromLetter(letter, this.nearbyPitch());
    if (natural === null) return;
    this.enterPitch(natural + keyAlteration(letter, this.bar().keySignature));
  }

  /**
   * Adds a note by pitch (staff entry, piano keyboard, letters). On a tab
   * track it goes on the cursor's string if playable there, otherwise on the
   * nearest string where it is.
   */
  enterPitch(pitch: number) {
    if (this.kind === "drums") return;
    if (this.kind === "stringed") {
      const string = this.stringFor(pitch);
      if (string === null) {
        this._message = `${pitchName(pitch, { spoken: true })} can't be played on this instrument`;
        this.emit("cursor");
        return;
      }
      this._cursor.string = string;
      this.setFret(pitch - this.openPitch(string));
      return;
    }
    const beat = this.beatAt();
    this.noteEntered?.(pitch);
    if (beat?.notes.some((note) => note.realValue === pitch)) {
      this._cursor.pitch = pitch;
      this.moved();
      return;
    }
    this.run(
      "Add note",
      this.cursorTargets,
      () => {
        const target = this.writableBeat();
        this.prepareForNote(target);
        const note = new model.Note();
        note.octave = Math.floor(pitch / 12);
        note.tone = pitch % 12;
        target.addNote(note);
        this._cursor.pitch = pitch;
      },
      pitchName(pitch, { spoken: true }),
    );
  }

  /** Sounding pitch of an open string, capo included. */
  private openPitch(string: number): number {
    return tuningOf(this.staff)[this.stringCount - string]! + this.staff.capo;
  }

  /** The string to play `pitch` on: the cursor's if possible, else the nearest. */
  private stringFor(pitch: number): number | null {
    const candidates: number[] = [];
    for (let string = 1; string <= this.stringCount; string++) {
      const fret = pitch - this.openPitch(string);
      if (fret >= 0 && fret <= MAX_FRET) candidates.push(string);
    }
    if (candidates.length === 0) return null;
    const beat = this.beatAt();
    const cursor = this._cursor.string;
    const free = (string: number) => string === cursor || !beat?.hasNoteOnString(string);
    const ranked = [...candidates].sort(
      (a, b) =>
        Number(free(b)) - Number(free(a)) ||
        Math.abs(a - cursor) - Math.abs(b - cursor) ||
        pitch - this.openPitch(a) - (pitch - this.openPitch(b)),
    );
    return ranked[0]!;
  }

  /** Adds a drum sound (its General MIDI key, e.g. 38 for the snare). */
  enterDrum(sound: number) {
    if (this.kind !== "drums") return;
    const beat = this.beatAt();
    const present = beat?.notes.find((note) => this.isDrum(note, sound));
    if (present) {
      this._cursor.pitch = sound;
      this._cursor.line = this.lineOfDrum(present);
      this.moved();
      return;
    }
    this.run(
      "Add note",
      this.drumNoteTargets,
      () => {
        const target = this.writableBeat();
        this.prepareForNote(target);
        const note = new model.Note();
        // Tracks with their own kit (Guitar Pro 6+) refer to it by index (#229).
        note.percussionArticulation = drumValueFor(this.track, sound);
        // On the line the cursor is on, when that is free; else on its usual line.
        const wanted = this._cursor.line;
        if (
          wanted !== null &&
          !this.drumOnLine(target, wanted) &&
          wanted !== drumTabString(sound)
        ) {
          setDrumLine(note, wanted);
        }
        target.addNote(note);
        this._cursor.pitch = sound;
        this._cursor.line = this.lineOfDrum(note);
      },
      drumNumberName(sound),
    );
  }

  /** Moves the note under the cursor up or down a semitone. */
  transpose(step: 1 | -1) {
    if (this.kind === "drums") {
      this.moveDrumToLine(step);
      return;
    }
    const note = this.noteAtCursor();
    if (!note) return;
    if (this.kind === "stringed") {
      const fret = note.fret + step;
      if (fret < 0 || fret > MAX_FRET) return;
      this.run(
        "Change note",
        this.cursorTargets,
        () => {
          const target = this.noteAtCursor()!;
          setNoteFret(target, fret);
          target.isTieDestination = false;
        },
        `Fret ${fret}`,
      );
      return;
    }
    const pitch = note.realValue + step;
    this.run(
      "Change note",
      this.cursorTargets,
      () => {
        const target = this.noteAtCursor()!;
        target.octave = Math.floor(pitch / 12);
        target.tone = pitch % 12;
        this._cursor.pitch = pitch;
      },
      pitchName(pitch, { spoken: true }),
    );
  }

  /**
   * Delete: with a selection, removes the selected beats (rests, notes or both)
   * in one undo step. Otherwise removes the note under the cursor, or the beat
   * itself when it holds no notes.
   */
  deleteAtCursor() {
    if (this._selection) {
      this.deleteBeats();
      return;
    }
    const beat = this.beatAt();
    if (!beat) return;
    // A drum cursor sits on a line of the drum tab: an empty line has nothing to delete.
    const onLine = this.kind === "drums" && this._cursor.line !== null;
    if (onLine && !this.noteAtCursor(beat) && beat.notes.length > 0) {
      this.announce("Nothing on this line");
      return;
    }
    const note =
      this.noteAtCursor(beat) ?? (this.kind === "stringed" ? null : (beat.notes.at(-1) ?? null));
    if (note) {
      this.run("Delete note", this.cursorTargets, () => {
        const target = this.noteAtCursor() ?? this.beatAt()!.notes.at(-1)!;
        // The cursor stays on the same line of a drum tab (#178).
        if (this.kind === "drums") this._cursor.line = this.lineOfDrum(target);
        target.beat.removeNote(target);
        this._cursor.pitch = null;
      });
      return;
    }
    if (!beat.isEmpty && beat.voice.beats.length > 1) this.deleteBeats();
  }

  /**
   * Removes only the note under the cursor (a double-click on the fretboard): no selection
   * handling, and an empty beat stays. Returns whether a note was removed.
   */
  removeCursorNote(): boolean {
    if (!this.noteAtCursor()) return false;
    this.run("Delete note", this.cursorTargets, () => {
      const target = this.noteAtCursor();
      if (target) {
        if (this.kind === "drums") this._cursor.line = this.lineOfDrum(target);
        target.beat.removeNote(target);
      }
      this._cursor.pitch = null;
    });
    return true;
  }

  /** Turns the selected beats (or the cursor's) into rests of the same length. */
  clearNotes(label = "Make rest") {
    const beats = this.selectedBeats();
    if (beats.length === 0 || beats.every((b) => b.notes.length === 0)) return;
    this.run(label, this.selectionTargets, () => {
      for (const beat of this.selectedBeats()) {
        for (const note of [...beat.notes]) beat.removeNote(note);
      }
      this._cursor.pitch = null;
    });
  }

  /** Removes the selected beats (or the cursor's). A bar left empty gets its rest back. */
  deleteBeats() {
    const positions = this.selectedPositions();
    const count = positions.flat().length;
    this.run(count > 1 ? "Delete beats" : "Delete beat", this.selectionTargets, () => {
      for (const barPositions of positions) {
        const bar = this.bar(barPositions[0]!.bar);
        const voice = bar.voices[this._cursor.voice];
        if (!voice) continue;
        const first = barPositions[0]!.beat;
        voice.beats.splice(first, barPositions.length);
        if (voice.beats.length === 0) {
          for (const beat of placeholderBeats(bar.masterBar, voice.index)) voice.addBeat(beat);
        }
      }
      const [start] = this._selection ? selectionRange(this._selection) : [this._cursor];
      this._cursor.bar = start.bar;
      this._cursor.beat = start.beat;
      this._selection = null;
    });
  }

  /** The palette's Insert beat and the Insert key: a rest before the cursor's beat (#228). */
  insertBeat() {
    this.insertRest("before");
  }

  /**
   * Inserts a rest before or after the cursor's beat (#228), as long as the value the palette
   * shows (the beat's own, or the chosen value in an empty bar), and puts the cursor on it. In
   * an empty bar its whole-bar rest becomes one rest of that value. The bar may end up short or
   * long: that is checked on play and save, not while editing.
   */
  insertRest(where: "before" | "after") {
    this.run(
      where === "before" ? "Insert rest before" : "Insert rest after",
      this.cursorTargets,
      () => {
        const current = this.writableBeat();
        this._selection = null;
        // Only an empty bar's stand-in is turned into the new rest. Anything else, a single
        // shorter rest included, is written music whose value the palette shows, so the new
        // rest copies it: the same rule setDuration and beatInfo use (#230).
        if (isPlaceholder(current)) {
          current.duration = this._entryDuration;
          current.dots = 0;
          current.tupletNumerator = 1;
          current.tupletDenominator = 1;
          current.isEmpty = false;
          this._cursor.beat = current.index;
          return;
        }
        const beat = newBeat(current.duration, current.dots, {
          numerator: current.tupletNumerator,
          denominator: current.tupletDenominator,
        });
        const at = current.index + (where === "after" ? 1 : 0);
        current.voice.beats.splice(at, 0, beat);
        this._cursor.beat = at;
      },
    );
  }

  /** Appends a rest after the cursor's beat (moving right at the end of a bar). */
  private addBeatAfterCursor() {
    this.run("Add beat", this.cursorTargets, () => {
      const current = this.writableBeat();
      const beat = newBeat(current.duration, current.dots, {
        numerator: current.tupletNumerator,
        denominator: current.tupletDenominator,
      });
      current.voice.beats.splice(current.index + 1, 0, beat);
      this._cursor.beat++;
      this._selection = null;
    });
  }

  private addBarAtEnd() {
    this.run(
      "Add bar",
      () => this.structureTargets(),
      () => {
        appendMasterBar(this.score);
        this._cursor.bar = this.staff.bars.length - 1;
        this._cursor.beat = 0;
        this._selection = null;
      },
    );
  }

  /**
   * Inserts an empty bar before or after the bar `at` (default: the cursor's), in every track,
   * with that bar's time signature, and puts the cursor in it.
   */
  insertBar(where: "before" | "after", at = this._cursor.bar) {
    if (!this.score.masterBars[at]) return;
    const index = where === "before" ? at : at + 1;
    this.run(
      "Insert bar",
      () => this.structureTargets(),
      () => {
        insertMasterBar(this.score, index, at);
        this.placeCursorInBar(index);
      },
      `Inserted bar ${index + 1}`,
    );
  }

  /**
   * Adds `count` empty bars after the last one (with its time signature), in one undo step; the
   * cursor stays where it is. For audio that runs past the end of the score.
   */
  appendBars(count: number) {
    const last = this.score.masterBars.length - 1;
    const bars = Math.floor(count);
    if (last < 0 || bars < 1) return;
    this.run(
      "Add bars",
      () => this.structureTargets(),
      () => {
        for (let i = 0; i < bars; i++) insertMasterBar(this.score, last + 1 + i, last + i);
      },
      bars === 1 ? "Added a bar" : `Added ${bars} bars`,
    );
  }

  /** Removes the bar `at` (default: the cursor's) from every track. A song keeps one bar. */
  deleteBar(at = this._cursor.bar): boolean {
    return this.deleteBars(at, at);
  }

  /**
   * Removes the bars `start`–`end` (inclusive) from every track in one undo step and puts the
   * cursor on the bar where they started. A song keeps one bar: deleting every bar of a longer
   * song leaves the first one, emptied in every track (#228).
   */
  deleteBars(start: number, end = start): boolean {
    const last = Math.min(end, this.score.masterBars.length - 1);
    if (!this.score.masterBars[start] || last < start) return false;
    const count = last - start + 1;
    const whole = count === this.score.masterBars.length;
    if (whole && count < 2) {
      this._message = "A song needs at least one bar";
      this.emit("cursor");
      return false;
    }
    this.run(
      count > 1 ? "Delete bars" : "Delete bar",
      () => [...this.structureTargets(), ...masterBarContent(this.score, start, last + 1)],
      () => {
        for (let index = last; index >= (whole ? 1 : start); index--) {
          removeMasterBar(this.score, index);
        }
        if (whole) {
          for (const track of this.score.tracks) {
            for (const staff of track.staves) clearBar(staff.bars[0]!);
          }
        }
        this.placeCursorInBar(Math.min(start, this.score.masterBars.length - 1));
      },
      count > 1 ? `Deleted bars ${start + 1}–${last + 1}` : `Deleted bar ${start + 1}`,
    );
    return true;
  }

  /** Copies the notes of the bar `at` (this track, this voice) to the clipboard. */
  copyBar(at = this._cursor.bar, record = true) {
    if (!this.score.masterBars[at]) return;
    this._cursor.bar = at;
    this._cursor.beat = 0;
    const last = this.beatCount(at) - 1;
    this._selection =
      last > 0 ? { anchor: { bar: at, beat: 0 }, head: { bar: at, beat: last } } : null;
    this.copy(record);
  }

  /** Copies the bar `at` and removes it from the song. */
  cutBar(at = this._cursor.bar) {
    if (!this.score.masterBars[at]) return;
    this.copyBar(at, false);
    track("cut");
    this.deleteBar(at);
  }

  /**
   * Inserts the copied bars as new bars after the bar `at` (default: the cursor's), keeping
   * the music that is there. Other tracks get empty bars. Paste (Ctrl+V) writes over instead.
   */
  pasteBarsAfter(at = this._cursor.bar) {
    const clipboard = this.clipboard;
    if (!clipboard || !this.score.masterBars[at]) return;
    const count = clipboard.bars.length;
    const beats = clipboard.bars.flat().length;
    this.run(
      "Paste bars",
      () => [
        ...this.structureTargets(),
        ...this.kitTargets(),
        ...(this._cursor.voice < this.bar().voices.length ? [] : staffContent(this.staff)),
      ],
      () => {
        ensureVoices(this.staff, this._cursor.voice + 1);
        clipboard.bars.forEach((copied, i) => {
          insertMasterBar(this.score, at + 1 + i, at + i);
          const voice = this.bar(at + 1 + i).voices[this._cursor.voice]!;
          voice.beats.splice(
            0,
            voice.beats.length,
            ...copied.map((c) => this.convertBeat(c, clipboard.kind)),
          );
        });
        this.placeCursorInBar(at + 1);
        this._selection = null;
      },
      `Pasted ${count} ${count === 1 ? "bar" : "bars"} (${beats} ${beats === 1 ? "beat" : "beats"})`,
    );
  }

  private placeCursorInBar(index: number) {
    this._cursor.bar = index;
    this._cursor.beat = 0;
    this._selection = null;
  }

  /** Objects whose lists change when bars or tracks are added or removed. */
  structureTargets(): object[] {
    return [this.score, ...this.score.tracks.flatMap((track) => [track, ...track.staves])];
  }

  private forSelectedBeats(label: string, change: (beat: Beat) => void, message?: string) {
    if (this.selectedBeats().length === 0 && !this.beatAt()?.isEmpty) return;
    this.run(
      label,
      this._selection ? this.selectionTargets : this.cursorTargets,
      () => {
        const beats = this._selection ? this.selectedBeats() : [this.writableBeat()];
        for (const beat of beats) change(beat);
      },
      message,
    );
  }

  setDuration(duration: Duration) {
    this._entryDuration = duration;
    const beat = this.beatAt();
    if (!this._selection && (!beat || isPlaceholder(beat))) {
      // Nothing written here yet: the value is used for the next note typed.
      this._message = noteValueLabel(duration);
      this.emit("cursor");
      return;
    }
    this.forSelectedBeats(
      "Change duration",
      (b) => {
        b.duration = duration;
      },
      noteValueLabel(duration),
    );
  }

  /** Shorter (`1`) or longer (`-1`) note value, like Guitar Pro's + and − keys. */
  stepDuration(step: 1 | -1) {
    this.setDuration(stepDuration(this.beatInfo.duration, step));
  }

  /** Toggles a single (`1`) or double (`2`) dot. */
  toggleDots(dots: 1 | 2) {
    const next = this.beatInfo.dots === dots ? 0 : dots;
    this.forSelectedBeats(
      "Change dots",
      (beat) => {
        beat.dots = next;
      },
      next === 0 ? "No dot" : next === 1 ? "Dotted" : "Double dotted",
    );
  }

  setTuplet(tuplet: Tuplet) {
    this.forSelectedBeats(
      "Change tuplet",
      (beat) => {
        beat.tupletNumerator = tuplet.numerator;
        beat.tupletDenominator = tuplet.denominator;
      },
      tuplet.numerator === 1 ? "No tuplet" : `Tuplet ${tuplet.numerator} in ${tuplet.denominator}`,
    );
  }

  /**
   * Ties the note under the cursor to the same note before it (or unties it).
   * On an empty string, adds a note tied to the previous beat's note there.
   */
  toggleTie() {
    const beat = this.beatAt();
    if (!beat || this.kind === "drums") return;
    const note = this.noteAtCursor(beat);
    const previous = beat.previousBeat;
    if (note) {
      const tied = !note.isTieDestination;
      this.run(tied ? "Tie note" : "Untie note", this.cursorTargets, () => {
        this.noteAtCursor()!.isTieDestination = tied;
      });
      return;
    }
    const origins =
      this.kind === "stringed"
        ? [previous?.getNoteOnString(this._cursor.string)].filter((n): n is Note => !!n)
        : (previous?.notes ?? []);
    if (origins.length === 0) return;
    this.run("Tie note", this.cursorTargets, () => {
      const target = this.writableBeat();
      this.prepareForNote(target);
      for (const origin of origins) {
        const tied = cloneNote(origin);
        tied.isTieDestination = true;
        target.addNote(tied);
      }
    });
  }

  // --- Effects, text and chords ---------------------------------------------

  /** Names of the effects on the cursor's note and beat ("palm mute", "grace note"). */
  private effectNames(): string[] {
    const beat = this.beatAt();
    if (!beat || isPlaceholder(beat)) return [];
    const note = this.noteAtCursor(beat);
    const names: string[] = [];
    if (note) {
      for (const effect of Object.values(NOTE_EFFECTS) as Effect[]) {
        // Accidentals are part of the pitch the status already names.
        if (effect.id === "trillSpeed" || effect.id === "accidental") continue;
        const value = (effect as (typeof NOTE_EFFECTS)[NoteEffectId]).get(note);
        if (value !== effectOff(effect)) names.push(activeEffectName(effect, value));
      }
      if (note.hasBend) names.push("bend");
    }
    for (const effect of Object.values(BEAT_EFFECTS) as Effect[]) {
      const value = (effect as (typeof BEAT_EFFECTS)[BeatEffectId]).get(beat);
      if (value !== effectOff(effect)) names.push(activeEffectName(effect, value));
    }
    if (beat.hasWhammyBar) names.push("whammy bar");
    if (beat.graceType !== GraceType.None) names.push("grace note");
    return names;
  }

  /** The effects at the cursor, as plain data. */
  get effects(): EffectsInfo {
    const beat = this.beatAt();
    const written = beat && !isPlaceholder(beat) ? beat : null;
    const note = written ? this.noteAtCursor(written) : null;
    const read = <T>(effects: Record<string, { get(target: T): number }>, target: T) =>
      Object.fromEntries(Object.entries(effects).map(([id, e]) => [id, e.get(target)]));
    return {
      note: note ? (read(NOTE_EFFECTS, note) as Record<NoteEffectId, number>) : null,
      beat:
        written && written.notes.length > 0
          ? (read(BEAT_EFFECTS, written) as Record<BeatEffectId, number>)
          : null,
      bend: note ? bendOf(note) : null,
      whammy: written ? whammyOf(written) : null,
      grace: written?.graceType ?? GraceType.None,
      text: beat?.text ?? null,
      chord: beat ? chordOf(beat) : null,
    };
  }

  /** The notes effects apply to: every note of the selected beats, or the cursor's note. */
  private effectNotes(): Note[] {
    if (this._selection) return this.selectedBeats().flatMap((beat) => beat.notes);
    const note = this.noteAtCursor();
    return note ? [note] : [];
  }

  /** The beats beat effects apply to: the selected beats with notes, or the cursor's. */
  private effectBeats(): Beat[] {
    const beats = this._selection ? this.selectedBeats() : [this.beatAt()];
    return beats.filter((beat): beat is Beat => !!beat && !beat.isEmpty && beat.notes.length > 0);
  }

  /** Says why nothing happened (no undo step), e.g. "No note at the cursor". */
  private refuse(message: string) {
    this.announce(message);
  }

  /** Announces a message (to screen readers, in the status) without changing anything. */
  announce(message: string) {
    this.pendingDigit = null;
    this.pendingDrum = null;
    this._message = message;
    this.emit("cursor");
  }

  private get effectTargets() {
    return this._selection ? this.selectionTargets : this.cursorTargets;
  }

  /** Why an effect can't be used here, or null when it can. */
  private effectProblem(effect: Effect, targets: readonly unknown[]): string | null {
    if (!effectAvailable(effect, this.kind)) return unavailableText(effect);
    if (targets.length === 0) {
      return effect.scope === "note" ? "No note at the cursor" : "No notes on this beat";
    }
    return null;
  }

  /** Sets a note effect on the cursor's note (or every selected note). */
  setNoteEffect(id: NoteEffectId, value: number) {
    const effect: Effect = NOTE_EFFECTS[id];
    const notes = this.effectNotes();
    const problem = this.effectProblem(effect, notes);
    if (problem) return this.refuse(problem);
    const off = value === effectOff(effect);
    if (
      !off &&
      id === "hammerPull" &&
      !notes.some((n) => model.Note.findHammerPullDestination(n))
    ) {
      return this.refuse("A hammer-on or pull-off needs a next note on the same string");
    }
    if (
      !off &&
      id === "slideOut" &&
      (value === model.SlideOutType.Shift || value === model.SlideOutType.Legato) &&
      !notes.some((n) => model.Note.nextNoteOnSameLine(n))
    ) {
      return this.refuse("A slide to the next note needs a next note on the same string");
    }
    const had = notes.some((n) => NOTE_EFFECTS[id].get(n) !== effectOff(effect));
    const label = off
      ? `Remove ${effect.label.toLowerCase()}`
      : had
        ? `Change ${effect.label.toLowerCase()}`
        : `Add ${effect.label.toLowerCase()}`;
    this.run(
      label,
      this.effectTargets,
      () => {
        for (const note of this.effectNotes()) NOTE_EFFECTS[id].set(note, value);
      },
      effectText(effect, value),
    );
  }

  /** Switches a note effect on (its usual value) or, when every target has it, off. */
  toggleNoteEffect(id: NoteEffectId) {
    const effect: Effect = NOTE_EFFECTS[id];
    const notes = this.effectNotes();
    const on =
      notes.length > 0 && notes.every((n) => NOTE_EFFECTS[id].get(n) !== effectOff(effect));
    this.setNoteEffect(id, on ? effectOff(effect) : effect.on);
  }

  /** Sets a beat effect on the cursor's beat (or every selected beat). */
  setBeatEffect(id: BeatEffectId, value: number) {
    const effect: Effect = BEAT_EFFECTS[id];
    const beats = this.effectBeats();
    const problem = this.effectProblem(effect, beats);
    if (problem) return this.refuse(problem);
    const off = value === effectOff(effect);
    const had = beats.some((b) => BEAT_EFFECTS[id].get(b) !== effectOff(effect));
    const label = off
      ? `Remove ${effect.label.toLowerCase()}`
      : had
        ? `Change ${effect.label.toLowerCase()}`
        : `Add ${effect.label.toLowerCase()}`;
    this.run(
      label,
      this.effectTargets,
      () => {
        for (const beat of this.effectBeats()) BEAT_EFFECTS[id].set(beat, value);
      },
      effectText(effect, value),
    );
  }

  toggleBeatEffect(id: BeatEffectId) {
    const effect: Effect = BEAT_EFFECTS[id];
    const beats = this.effectBeats();
    const on =
      beats.length > 0 && beats.every((b) => BEAT_EFFECTS[id].get(b) !== effectOff(effect));
    this.setBeatEffect(id, on ? effectOff(effect) : effect.on);
  }

  // --- Palette state (#53) ----------------------------------------------------

  /**
   * Whether an effect is set on the selection (or the cursor's note or beat):
   * on every target, on some of them ("mixed"), or on none. With `value`,
   * whether it has that value; without, whether it is anything but off.
   */
  effectState(scope: "note" | "beat", id: string, value?: number): ToggleState {
    const effect = (scope === "note" ? NOTE_EFFECTS : BEAT_EFFECTS)[
      id as keyof typeof NOTE_EFFECTS & keyof typeof BEAT_EFFECTS
    ] as Effect | undefined;
    if (!effect) return "off";
    const read = (target: Note | Beat) =>
      (effect as unknown as { get(t: Note | Beat): number }).get(target);
    const targets: (Note | Beat)[] = scope === "note" ? this.effectNotes() : this.effectBeats();
    const on = (target: Note | Beat) =>
      value === undefined ? read(target) !== effectOff(effect) : read(target) === value;
    return stateOf(targets.map(on));
  }

  /** Whether `test` holds for the selected beats (or the cursor's beat): all, some or none. */
  beatsState(test: (beat: Beat) => boolean): ToggleState {
    const beats = this._selection ? this.selectedBeats() : [this.beatAt()];
    return stateOf(beats.filter((b): b is Beat => !!b && !isPlaceholder(b)).map(test));
  }

  /** The value an exclusive group shows (one pressed button): the cursor's note or beat. */
  effectValue(scope: "note" | "beat", id: string): number | null {
    const info = this.effects;
    const values = (scope === "note" ? info.note : info.beat) as Record<string, number> | null;
    return values?.[id] ?? null;
  }

  /** Fermata on the selected beats (or the cursor's beat). */
  get fermataState(): ToggleState {
    return stateOf(this.effectBeats().map((beat) => beat.fermata !== null));
  }

  /** Puts a fermata on the selected beats (or the cursor's beat), or takes it off them all. */
  toggleFermata() {
    const beats = this.effectBeats();
    if (beats.length === 0) return this.refuse("No notes on this beat");
    const off = beats.every((beat) => beat.fermata !== null);
    const bars = beats.map((beat) => beat.voice.bar.index);
    this.run(
      off ? "Remove fermata" : "Add fermata",
      () => masterBarContent(this.score, Math.min(...bars), Math.max(...bars)),
      () => {
        for (const beat of this.effectBeats()) {
          const masterBar = beat.voice.bar.masterBar;
          // alphaTab keeps a beat's fermata on the beat and in its master bar.
          if (off) {
            beat.fermata = null;
            masterBar.fermata?.delete(beat.playbackStart);
            if (masterBar.fermata?.size === 0) masterBar.fermata = null;
          } else if (!beat.fermata) {
            const fermata = new model.Fermata();
            fermata.type = model.FermataType.Medium;
            fermata.length = 1;
            beat.fermata = fermata;
            masterBar.addFermata(beat.playbackStart, fermata);
          }
        }
      },
      off ? "Fermata off" : "Fermata",
    );
  }

  /** Whether the cursor's bar starts or ends a repeat. */
  repeatState(side: "start" | "end"): boolean {
    const masterBar = this.score.masterBars[this._cursor.bar];
    if (!masterBar) return false;
    return side === "start" ? masterBar.isRepeatStart : masterBar.repeatCount > 0;
  }

  /** Opens or closes a repeat at the cursor's bar (a closing repeat plays twice). */
  toggleRepeat(side: "start" | "end") {
    const index = this._cursor.bar;
    const on = !this.repeatState(side);
    const what = side === "start" ? "repeat start" : "repeat end";
    this.run(
      on ? `Add ${what}` : `Remove ${what}`,
      () => masterBarContent(this.score, index),
      () => {
        const masterBar = this.score.masterBars[index]!;
        if (side === "start") masterBar.isRepeatStart = on;
        else masterBar.repeatCount = on ? 2 : 0;
      },
      on ? `${what[0]!.toUpperCase()}${what.slice(1)}` : `No ${what}`,
    );
  }

  /** How many times the repeat ending at a bar (the cursor's by default) plays; 0: none. */
  repeatCount(bar = this._cursor.bar): number {
    return this.score.masterBars[bar]?.repeatCount ?? 0;
  }

  /**
   * Ends a repeat at a bar (the cursor's by default) that plays `count` times, or removes it
   * with 0 (#228). One undo step; the count is saved with the file and followed by playback.
   */
  setRepeatEnd(count: number, bar = this._cursor.bar) {
    const masterBar = this.score.masterBars[bar];
    if (!masterBar) return;
    const times = count <= 0 ? 0 : Math.min(MAX_REPEAT_COUNT, Math.max(2, Math.round(count)));
    if (masterBar.repeatCount === times) return;
    this.run(
      "Repeat end",
      () => masterBarContent(this.score, bar),
      () => {
        masterBar.repeatCount = times;
      },
      times === 0 ? "No repeat end" : `Repeat end: play ${times} times`,
    );
  }

  // --- Clefs, barlines and bar repeat signs (#272) ---------------------------------------------

  /** The bars a bar level sign applies to: the selected bars, or the cursor's bar. */
  private selectedBarRange(): [number, number] {
    if (!this._selection) return [this._cursor.bar, this._cursor.bar];
    const [start, end] = selectionRange(this._selection);
    return [start.bar, end.bar];
  }

  private barIndexes([from, to]: [number, number]): number[] {
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }

  /** Whether the selected bars (or the cursor's) of this track have the clef. */
  clefState(clef: model.Clef, ottava: model.Ottavia): ToggleState {
    const bars = this.barIndexes(this.selectedBarRange()).map((i) => this.staff.bars[i]);
    return stateOf(bars.map((bar) => !!bar && hasClef(bar, clef, ottava)));
  }

  /**
   * Writes a clef on this track from the cursor's bar to the next clef change (or on the selected
   * bars). Pressed again where it is already, the clef is taken off: the bars go back to the clef
   * before them. One undo step.
   */
  setClef(clef: model.Clef, ottava: model.Ottavia) {
    if (this.kind === "drums") return this.refuse("Clefs can't be changed on drum tracks");
    const staff = this.staff;
    const [first, last] = this.selectedBarRange();
    const range = clefRange(staff, first, this._selection ? last : undefined);
    const off = this.clefState(clef, ottava) === "on";
    const next = off ? clefBefore(staff, range[0]) : { clef, ottava };
    if (this.barIndexes(range).every((i) => hasClef(staff.bars[i]!, next.clef, next.ottava))) {
      return this.refuse(`Already a ${clefName(clef, ottava)}`);
    }
    const name = clefName(next.clef, next.ottava);
    this.run(
      off ? "Remove clef" : "Change clef",
      () => this.barIndexes(range).flatMap((i) => [...barContent(staff.bars[i]!)]),
      () => applyClef(staff, range, next.clef, next.ottava),
      range[0] === range[1]
        ? `Bar ${range[0] + 1}: ${name}`
        : `Bars ${range[0] + 1}–${range[1] + 1}: ${name}`,
    );
  }

  /** Whether the selected bars (or the cursor's) end with a barline of `style`. */
  barlineState(style: BarlineStyle): ToggleState {
    return stateOf(
      this.barIndexes(this.selectedBarRange()).map((i) => barlineOf(this.score, i) === style),
    );
  }

  /**
   * Ends the cursor's bar (or every selected bar) with a barline of `style`, on all tracks.
   * Pressed again where it is already, the bars end with a normal barline. One undo step.
   */
  setBarline(style: BarlineStyle) {
    const range = this.selectedBarRange();
    const next = style !== "normal" && this.barlineState(style) === "on" ? "normal" : style;
    const bars = this.barIndexes(range);
    if (bars.every((i) => barlineOf(this.score, i) === next)) return;
    const label = BARLINES.find((b) => b.style === next)!.label;
    this.run(
      next === "normal" ? "Remove barline" : "Change barline",
      () => masterBarContent(this.score, range[0], range[1]),
      () => {
        for (const i of bars) applyBarline(this.score, i, next);
      },
      bars.length === 1 ? `${label} after bar ${range[0] + 1}` : `${label}s`,
    );
  }

  /** The bars a "repeat the previous `count` bars" sign goes on: one or two per selected bar. */
  private barRepeatTargets(count: 1 | 2): number[] | null {
    const [from, to] = this.selectedBarRange();
    if (count === 1) {
      const bars = this.barIndexes([from, to]);
      return bars.every((i) => barRepeatBars(this.staff, i, 1)) ? bars : null;
    }
    const bars: number[] = [];
    for (let i = from; i === from || i + 1 <= to; i += 2) {
      const pair = barRepeatBars(this.staff, i, 2);
      if (!pair) return bars.length > 0 ? bars : null;
      bars.push(...pair);
    }
    return bars;
  }

  /** Whether a bar repeat sign of `count` bars is on the selected bars (or the cursor's). */
  barRepeatState(count: 1 | 2): ToggleState {
    const bars = this.barIndexes(this.selectedBarRange()).map((i) => this.staff.bars[i]);
    return stateOf(bars.map((bar) => barRepeatOf(bar) === count));
  }

  /** Whether there are enough bars before the cursor's bar for the sign (and a next one for two). */
  canRepeatBars(count: 1 | 2): boolean {
    return this.barRepeatState(count) === "on" || this.barRepeatTargets(count) !== null;
  }

  /** Whether putting the sign there would replace notes (the palette asks first). */
  barRepeatReplacesMusic(count: 1 | 2): boolean {
    if (this.barRepeatState(count) === "on") return false;
    const bars = this.barRepeatTargets(count) ?? [];
    return bars.some((i) => barHasMusic(this.staff.bars[i]!));
  }

  /**
   * Puts a "repeat the previous bar" (or "previous two bars") sign on the cursor's bar or the
   * selected bars of this track, replacing their music; playback repeats the bars before it.
   * Pressed again where the sign is, takes it off. One undo step.
   */
  setBarRepeat(count: 1 | 2) {
    const staff = this.staff;
    if (this.barRepeatState(count) === "on") {
      const bars = [
        ...new Set(
          this.barIndexes(this.selectedBarRange()).flatMap((i) => barRepeatGroup(staff, i)),
        ),
      ];
      this.run(
        "Remove bar repeat",
        () => bars.flatMap((i) => [...barContent(staff.bars[i]!)]),
        () => removeBarRepeat(staff, bars),
        "Bar repeat removed",
      );
      return;
    }
    const bars = this.barRepeatTargets(count);
    if (!bars) {
      return this.refuse(
        count === 1
          ? "A bar repeat needs a bar before it"
          : "A two-bar repeat needs two bars before it and one after",
      );
    }
    // Signs already there that share a bar with the new ones go as a whole.
    const touched = [...new Set([...bars, ...bars.flatMap((i) => barRepeatGroup(staff, i))])];
    this._selection = null;
    this.run(
      "Add bar repeat",
      () => touched.flatMap((i) => [...barContent(staff.bars[i]!)]),
      () => {
        removeBarRepeat(staff, touched);
        applyBarRepeat(staff, bars, count);
        this._cursor.beat = 0;
      },
      count === 1 ? "Repeat the previous bar" : "Repeat the previous two bars",
    );
  }

  /** The other bar of a two-bar repeat sign at the cursor (its sign goes when this bar is edited). */
  private barRepeatPartners(): object[] {
    const index = this._cursor.bar;
    return barRepeatGroup(this.staff, index)
      .filter((i) => i !== index)
      .map((i) => this.staff.bars[i]!);
  }

  /** Inside an edit: writing into a bar with a repeat sign takes the sign off. */
  private clearBarRepeatAtCursor() {
    const group = barRepeatGroup(this.staff, this._cursor.bar);
    if (group.length > 0) removeBarRepeat(this.staff, group);
  }

  // --- Slurs, chord ties and stems (#273) ------------------------------------------------------

  /** The beats with notes a slur, chord tie or stem applies to: the selection, or the cursor's. */
  private writtenBeats(): Beat[] {
    const beats = this._selection ? this.selectedBeats() : [this.beatAt()];
    return beats.filter((b): b is Beat => !!b && !isPlaceholder(b) && b.notes.length > 0);
  }

  /** Every bar's content (of this track) that holds one of `beats`, for an undo step. */
  private barsOf(beats: readonly Beat[]): object[] {
    const bars = [...new Set(beats.map((beat) => beat.voice.bar))];
    return bars.flatMap((bar) => [...barContent(bar)]);
  }

  /** Whether the selected notes (or the cursor's) are under a slur. */
  get slurState(): ToggleState {
    return stateOf(this.writtenBeats().map(inSlur));
  }

  /**
   * Slurs the selected notes (from the first to the last), or the cursor's note to the next one;
   * they play legato. Pressed on notes under a slur, takes the slur off. One undo step.
   */
  toggleSlur() {
    if (this.kind === "drums") return this.refuse("Slurs are not available on drum tracks");
    const beats = this.writtenBeats();
    if (beats.length === 0) return this.refuse("No note at the cursor");
    if (this.slurState === "on") {
      const slurred = beats.flatMap(slurOf);
      this.run(
        "Remove slur",
        () => this.barsOf(slurred),
        () => removeSlurs(beats),
        "Slur off",
      );
      return;
    }
    // From the first note to the last: rests in between are under the slur too.
    let span: Beat[];
    if (this._selection) {
      const selected = this.selectedBeats();
      span = selected.slice(selected.indexOf(beats[0]!), selected.indexOf(beats.at(-1)!) + 1);
    } else {
      const next = beats[0]!.nextBeat;
      span = next && !next.isRest ? [beats[0]!, next] : [];
    }
    if (span.length < 2) return this.refuse("A slur needs a next note");
    this.run(
      "Add slur",
      () => this.barsOf(span),
      () => applySlur(span),
      "Slur",
    );
  }

  /** The beats a chord tie goes on: the selected beats, or the cursor's (an empty one too). */
  private tieChordBeats(): Beat[] {
    const beats = this._selection ? this.selectedBeats() : [this.beatAt()];
    return beats.filter((b): b is Beat => !!b);
  }

  /** Whether every note of the selected beats (or the cursor's) is tied to the one before. */
  get tieChordState(): ToggleState {
    return stateOf(
      this.tieChordBeats()
        .filter((b) => !isPlaceholder(b) && b.notes.length > 0)
        .map((b) => b.notes.every((n) => n.isTieDestination)),
    );
  }

  /**
   * Ties every note of the cursor's beat (or of each selected beat) to the matching note of the
   * beat before (same string, or same pitch), adding the notes that are missing. Pressed where the
   * whole chord is tied, unties it. One undo step.
   */
  toggleTieChord() {
    if (this.kind === "drums") return this.refuse("Ties are not available on drum tracks");
    const targets = this._selection ? this.selectionTargets : this.cursorTargets;
    if (this.tieChordState === "on") {
      this.run(
        "Untie chord",
        targets,
        () => {
          for (const beat of this.tieChordBeats()) {
            for (const note of beat.notes) note.isTieDestination = false;
          }
        },
        "Chord untied",
      );
      return;
    }
    const tieable = this.tieChordBeats().some((b) => (b.previousBeat?.notes.length ?? 0) > 0);
    if (!tieable) return this.refuse("No notes before to tie to");
    this.run(
      "Tie chord",
      targets,
      () => {
        const beats = this._selection ? this.selectedBeats() : [this.writableBeat()];
        // In order: a beat ties to the beat before as it is after its own ties.
        for (const beat of beats) {
          const origins = beat.previousBeat?.notes ?? [];
          if (origins.length === 0) continue;
          this.prepareForNote(beat);
          for (const origin of origins) {
            const target = tieTarget(beat, origin);
            if (target) {
              target.isTieDestination = true;
            } else if (!beat.notes.some((n) => n.isStringed && n.string === origin.string)) {
              const tied = cloneNote(origin);
              tied.isTieDestination = true;
              beat.addNote(tied);
            }
          }
        }
      },
      "Chord tied",
    );
  }

  /** Whether the stems of the selected beats (or the cursor's) point that way. */
  stemState(direction: StemDirection): ToggleState {
    const value = STEM_VALUES[direction];
    return stateOf(this.effectBeats().map((b) => b.preferredBeamDirection === value));
  }

  /**
   * Points the stems of the cursor's beat (or the selected beats) up or down. Pressed where they
   * already point that way, the stems go back to automatic. One undo step.
   */
  setStemDirection(direction: StemDirection) {
    const beats = this.effectBeats();
    if (beats.length === 0) return this.refuse("No notes on this beat");
    const automatic = this.stemState(direction) === "on";
    const value = automatic ? null : STEM_VALUES[direction];
    this.run(
      automatic ? "Automatic stems" : direction === "up" ? "Stems up" : "Stems down",
      this.effectTargets,
      () => {
        for (const beat of this.effectBeats()) beat.preferredBeamDirection = value;
      },
      automatic ? "Automatic stem direction" : direction === "up" ? "Stem up" : "Stem down",
    );
  }

  /** Bends the cursor's note (or every selected note); null removes the bend. */
  setBend(points: readonly CurvePoint[] | null) {
    if (this.kind !== "stringed") return this.refuse("Bends are only available on tab tracks");
    const notes = this.effectNotes();
    if (notes.length === 0) return this.refuse("No note at the cursor");
    const had = notes.some((n) => n.hasBend);
    this.run(
      points ? (had ? "Change bend" : "Add bend") : "Remove bend",
      this.effectTargets,
      () => {
        for (const note of this.effectNotes()) setBend(note, points);
      },
      points ? "Bend" : "Bend off",
    );
  }

  /** Puts a whammy bar curve on the cursor's beat (or the selected beats); null removes it. */
  setWhammy(points: readonly CurvePoint[] | null) {
    if (this.kind !== "stringed")
      return this.refuse("The whammy bar is only available on tab tracks");
    const beats = this.effectBeats();
    if (beats.length === 0) return this.refuse("No notes on this beat");
    const had = beats.some((b) => b.hasWhammyBar);
    this.run(
      points ? (had ? "Change whammy bar" : "Add whammy bar") : "Remove whammy bar",
      this.effectTargets,
      () => {
        for (const beat of this.effectBeats()) setWhammy(beat, points);
      },
      points ? "Whammy bar" : "Whammy bar off",
    );
  }

  /**
   * Adds a grace note before the cursor's note (a copy of it, which can then
   * be changed), played before the beat or on it. Grace notes take no time in
   * the bar. On a grace note, changes how it is played; `GraceType.None`
   * turns it into a normal note.
   */
  setGrace(type: model.GraceType) {
    const beat = this.beatAt();
    if (!beat || isPlaceholder(beat) || beat.notes.length === 0) {
      return this.refuse("No note at the cursor");
    }
    if (beat.graceType !== GraceType.None) {
      if (type === beat.graceType) return;
      this.run(
        type === GraceType.None ? "Remove grace note" : "Change grace note",
        this.cursorTargets,
        () => {
          this.beatAt()!.graceType = type;
        },
        type === GraceType.None ? "Normal note" : graceText(type),
      );
      return;
    }
    if (type === GraceType.None) return;
    this.run(
      "Add grace note",
      this.cursorTargets,
      () => {
        const current = this.beatAt()!;
        const grace = newBeat(D.ThirtySecond);
        grace.graceType = type;
        const source = this.noteAtCursor(current) ?? current.notes[0]!;
        grace.addNote(plainNote(source));
        current.voice.beats.splice(current.index, 0, grace);
        // The cursor stays at this position: on the new grace note.
      },
      `${graceText(type)}: type its fret or pitch`,
    );
  }

  /** Writes free text above the cursor's beat (null or "" removes it). */
  setText(text: string | null) {
    const beat = this.beatAt();
    if (!beat || beat.isEmpty) return this.refuse("Text goes on a note or rest");
    const value = text?.trim() ? text.trim() : null;
    if ((beat.text ?? null) === value) return;
    this.run(
      value === null ? "Remove text" : beat.text ? "Change text" : "Add text",
      this.cursorTargets,
      () => {
        this.beatAt()!.text = value;
      },
      value === null ? "Text removed" : `Text: ${value}`,
    );
  }

  /** Writes a chord (name and diagram) on the cursor's beat; null removes it. */
  setChord(spec: ChordSpec | null) {
    const beat = this.beatAt();
    if (!beat || beat.isEmpty) return this.refuse("Chords go on a note or rest");
    if (!spec && !beat.chordId) return;
    this.run(
      spec ? (beat.chordId ? "Change chord" : "Add chord") : "Remove chord",
      () => [this.staff, ...barContent(this.bar())],
      () => setChord(this.beatAt()!, spec),
      spec ? `Chord ${spec.name}` : "Chord removed",
    );
  }

  /**
   * Runs a change to the song's structure (bars `from`–`to`, in every
   * track) as one undo step.
   */
  editBars(label: string, range: { from: number; to: number }, apply: () => void, message = label) {
    this.run(label, () => masterBarContent(this.score, range.from, range.to), apply, message);
  }

  /** Pitches of the selected beats (or the cursor's), for naming the chord they form. */
  selectedPitches(): number[] {
    const beats = this._selection ? this.selectedBeats() : [this.beatAt()];
    return beats.flatMap((beat) =>
      beat && !beat.isEmpty
        ? beat.notes.filter((n) => !n.isPercussion).map((n) => n.realValue)
        : [],
    );
  }

  // --- Clipboard ---------------------------------------------------------------

  copy(record = true) {
    const bars = this.selectedPositions()
      .map((positions) =>
        positions
          .map((p) => this.beatAt(p))
          .filter((beat): beat is Beat => beat !== null && !beat.isEmpty)
          .map((beat) => ({
            beat: cloneBeat(beat),
            pitches: beat.notes.map(pitchOf),
            drums: beat.notes.map((note) => (note.isPercussion ? drumIdOf(note) : -1)),
            track: this.track,
          })),
      )
      .filter((beats) => beats.length > 0);
    const count = bars.flat().length;
    if (count === 0) return;
    this.sharedClipboard.set({ kind: this.kind, bars });
    if (record) track("copy");
    this._message = `Copied ${count} ${count === 1 ? "beat" : "beats"}`;
    this.emit("cursor");
  }

  cut() {
    this.copy(false);
    if (this.clipboard) {
      track("cut");
      this.clearNotes("Cut");
    }
  }

  /**
   * Pastes over the music from the cursor on, bar by bar as it was copied
   * (the first copied bar at the cursor, the next ones at the start of the
   * following bars). Bars are added at the end of the song when needed.
   * With a selection, the paste replaces it instead (see {@link replaceSelectionWithClip}).
   */
  paste() {
    const clipboard = this.clipboard;
    if (!clipboard) return;
    if (clipboard.allTracks) {
      this.pasteAllTracks(clipboard.allTracks);
      return;
    }
    if (this._selection) {
      this.pasteOverSelection(clipboard, this._selection);
      return;
    }
    const start = { bar: this._cursor.bar, beat: this._cursor.beat };
    const barsNeeded = start.bar + clipboard.bars.length - this.staff.bars.length;
    const count = clipboard.bars.flat().length;
    this.run(
      "Paste",
      () => [
        ...this.structureTargets(),
        ...this.kitTargets(),
        ...clipboard.bars.flatMap((_, i) => {
          const bar = this.staff.bars[start.bar + i];
          return bar ? [...barContent(bar)] : [];
        }),
        ...(this._cursor.voice < this.bar().voices.length ? [] : staffContent(this.staff)),
      ],
      () => {
        for (let i = 0; i < barsNeeded; i++) appendMasterBar(this.score);
        ensureVoices(this.staff, this._cursor.voice + 1);
        let end = start;
        clipboard.bars.forEach((copied, i) => {
          const bar = this.bar(start.bar + i);
          const voice = bar.voices[this._cursor.voice]!;
          const placeholder =
            voice.beats.length === 1 &&
            (voice.beats[0]!.isEmpty || voice.beats[0]!.notes.length === 0);
          const from = placeholder ? 0 : i === 0 ? start.beat : 0;
          const beats = copied.map((c) => this.convertBeat(c, clipboard.kind));
          voice.beats.splice(from, placeholder ? voice.beats.length : beats.length, ...beats);
          end = { bar: bar.index, beat: from + beats.length - 1 };
        });
        this._selection = { anchor: start, head: end };
        this._cursor.bar = end.bar;
        this._cursor.beat = end.beat;
      },
      `Pasted ${count} ${count === 1 ? "beat" : "beats"}`,
    );
  }

  /** Replaces the selection with the clipboard as one undo step, selecting what was pasted. */
  private pasteOverSelection(clipboard: ClipboardContent, selection: Selection) {
    const [start, end] = selectionRange(selection);
    const convert = () =>
      clipboard.bars.map((copied) => copied.map((c) => this.convertBeat(c, clipboard.kind)));
    const target = { track: this._cursor.track, voice: this._cursor.voice };
    // Only the note values matter here: the copied beats as they are (converting them could add
    // drums to the kit outside the undo step).
    const lengths = clipboard.bars.map((copied) => copied.map((c) => c.beat));
    const added = barsAddedByPaste(this.score, target, selection, lengths);
    const count = clipboard.bars.flat().length;
    this.run(
      "Paste",
      () => [
        ...this.structureTargets(),
        ...this.kitTargets(),
        // Before: the selected bars. After: the bars added for a longer clip too.
        ...masterBarContent(this.score, start.bar, end.bar + added),
        ...(this._cursor.voice < this.bar().voices.length ? [] : staffContent(this.staff)),
      ],
      () => {
        const pasted = replaceSelectionWithClip(this.score, target, selection, convert());
        if (!pasted) return;
        this._selection = { anchor: pasted.first, head: pasted.last };
        this._cursor.bar = pasted.last.bar;
        this._cursor.beat = pasted.last.beat;
      },
      `Pasted ${count} ${count === 1 ? "beat" : "beats"} over the selection` +
        (added > 0 ? `, added ${added} ${added === 1 ? "bar" : "bars"}` : ""),
    );
  }

  // --- All tracks (#278) ------------------------------------------------------

  /**
   * The time span of the selection (or of the cursor's beat), measured on this track and voice:
   * the bars it covers and the part of each, in ticks, that every track is cut at.
   */
  private allTracksSpan(): { bar: number; windows: ReturnType<typeof spanWindows> } | null {
    const [start, end] = this._selection
      ? selectionRange(this._selection)
      : [this._cursor, this._cursor];
    const voice = (bar: number) => this.staff.bars[bar]?.voices[this._cursor.voice];
    const first = voice(start.bar);
    const last = voice(end.bar);
    if (!first || !last) return null;
    const endBeat = last.beats[end.beat];
    const endTick =
      !endBeat || endBeat.isEmpty ? Infinity : beatStart(last, end.beat) + beatTicks(endBeat);
    return {
      bar: start.bar,
      windows: spanWindows(start.bar, beatStart(first, start.beat), end.bar, endTick),
    };
  }

  /** Runs `apply` as if `index` were the edited track (to convert beats for it). */
  private onTrack<T>(index: number, apply: () => T): T {
    const saved = this._cursor.track;
    this._cursor.track = index;
    try {
      return apply();
    } finally {
      this._cursor.track = saved;
    }
  }

  /**
   * Copies the selected time span of every track (#278), hidden and drum tracks included, both
   * voices of each. Plain {@link copy} stays the one for this track. Returns whether anything was
   * copied.
   */
  copyAllTracks(record = true): boolean {
    const span = this.allTracksSpan();
    if (!span) return false;
    let count = 0;
    // Every staff of every track: a grand staff's lower staff too.
    const tracks = this.score.tracks.flatMap((source, index) =>
      realStaves(source).map((staff) => ({
        track: index,
        staff: source.staves.indexOf(staff),
        kind: trackKind(source),
        voices: Array.from({ length: MAX_VOICES }, (_, voice) =>
          span.windows.map((window, i) =>
            beatsInWindow(staff.bars[span.bar + i]?.voices[voice], window).map((beat) => {
              count++;
              return {
                beat: cloneBeat(beat),
                pitches: beat.notes.map(pitchOf),
                drums: beat.notes.map((note) => (note.isPercussion ? drumIdOf(note) : -1)),
                track: source,
              };
            }),
          ),
        ),
      })),
    );
    if (count === 0) return false;
    const own =
      tracks.find((part) => part.track === this._cursor.track && part.staff === 0)?.voices[
        this._cursor.voice
      ] ?? [];
    this.sharedClipboard.set({
      kind: this.kind,
      bars: own.filter((beats) => beats.length > 0),
      allTracks: { bar: span.bar, windows: span.windows, tracks },
    });
    if (record) track("copy");
    const bars = span.windows.length;
    this._message = `Copied ${bars} ${bars === 1 ? "bar" : "bars"} of all ${this.score.tracks.length} tracks`;
    this.emit("cursor");
    return true;
  }

  /** Copies the selected span of every track, then leaves rests there (#278). */
  cutAllTracks() {
    if (!this.copyAllTracks(false)) return;
    track("cut");
    this.clearAllTracks("Cut all tracks");
  }

  /** Leaves rests over the selected span of every track (#278); bar timing stays as it was. */
  deleteAllTracks() {
    this.clearAllTracks("Delete all tracks");
  }

  /** Takes the notes out of every beat in the span, on every track and voice, as one undo step. */
  private clearAllTracks(label: string) {
    const span = this.allTracksSpan();
    if (!span) return;
    const beats = () =>
      this.score.tracks.flatMap((t) =>
        realStaves(t).flatMap((staff) =>
          span.windows.flatMap((window, i) =>
            (staff.bars[span.bar + i]?.voices ?? []).flatMap((voice) =>
              beatsInWindow(voice, window),
            ),
          ),
        ),
      );
    if (beats().every((beat) => beat.notes.length === 0)) {
      this.refuse("Nothing to remove on any track there");
      return;
    }
    const last = span.bar + span.windows.length - 1;
    this.run(
      label,
      () => masterBarContent(this.score, span.bar, last),
      () => {
        for (const beat of beats()) {
          for (const note of [...beat.notes]) beat.removeNote(note);
        }
        this._cursor.pitch = null;
      },
      `${label === "Cut all tracks" ? "Cut" : "Deleted"} the notes of ${this.score.tracks.length} tracks, ` +
        (span.windows.length === 1 ? `bar ${span.bar + 1}` : `bars ${span.bar + 1}–${last + 1}`),
    );
  }

  /**
   * Pastes an all-tracks clip (#278): each track's music goes back on the track with the same
   * index, from the bar of the cursor (or the selection's first bar) on, at the same place in the
   * bar it was copied from. Bars are added at the end of the song when needed. A song with fewer
   * tracks gets the tracks it has; the notice says how many were skipped.
   */
  private pasteAllTracks(clip: AllTracksClip) {
    const at = this._selection ? selectionRange(this._selection)[0].bar : this._cursor.bar;
    const count = clip.windows.length;
    const added = Math.max(0, at + count - this.score.masterBars.length);
    const staffOf = (part: AllTracksClip["tracks"][number]) =>
      this.score.tracks[part.track]?.staves[part.staff ?? 0];
    const parts = clip.tracks.filter((part) => staffOf(part) !== undefined);
    const copiedTracks = new Set(clip.tracks.map((part) => part.track)).size;
    const pastedTracks = new Set(parts.map((part) => part.track)).size;
    const skipped = copiedTracks - pastedTracks;
    const needsVoice = (part: (typeof parts)[number], voice: number) =>
      part.voices[voice]?.some((beats) => beats.length > 0) ?? false;
    const growing = parts
      .filter((part) => needsVoice(part, 1))
      .map((part) => staffOf(part)!)
      .filter((staff) => staff.bars[0]!.voices.length < 2);
    let pasted = false;
    this.run(
      "Paste",
      () => [
        ...this.structureTargets(),
        ...masterBarContent(this.score, at, at + count - 1),
        ...growing.flatMap((staff) => [...staffContent(staff)]),
      ],
      () => {
        pasted = true;
        for (let i = 0; i < added; i++) appendMasterBar(this.score);
        for (const part of parts) {
          const staff = staffOf(part)!;
          this.onTrack(part.track, () => {
            part.voices.forEach((bars, voice) => {
              if (!needsVoice(part, voice)) return;
              ensureVoices(staff, voice + 1);
              bars.forEach((copied, i) => {
                const target = staff.bars[at + i]?.voices[voice];
                if (!target) return;
                const beats = copied.map((c) => this.convertBeat(c, part.kind));
                writeWindow(target, clip.windows[i]!, beats);
              });
            });
          });
        }
        this.placeCursorInBar(at);
      },
      `Pasted ${count} ${count === 1 ? "bar" : "bars"} on ${pastedTracks} ${
        pastedTracks === 1 ? "track" : "tracks"
      }` + (added > 0 ? `, added ${added} ${added === 1 ? "bar" : "bars"}` : ""),
    );
    if (skipped > 0 && pasted) {
      this.notice?.(
        `Pasted ${pastedTracks} of ${copiedTracks} tracks: this song has only ${
          this.score.tracks.length
        }, so ${skipped} ${skipped === 1 ? "was" : "were"} skipped.`,
      );
    }
  }

  /** A fresh copy of a copied beat, adapted to this track: tab ↔ staff by pitch, drums only onto drums. */
  private convertBeat({ beat, pitches, drums, track }: CopiedBeat, from: TrackKind): Beat {
    const copy = cloneBeat(beat);
    const to = this.kind;
    const notes = [...copy.notes];
    for (const note of notes) copy.removeNote(note);
    notes.forEach((note, i) => {
      const pitch = pitches[i]!;
      if ((from === "drums") !== (to === "drums")) return;
      if (to === "drums") {
        // Another drum track may have another kit (or none): the drum is looked up there (#229).
        // On the same track the saved kit index is kept (it is the very drum copied), but only
        // while it still is that drum: an undo since the copy may have taken it out of the kit,
        // and a drum entered later may have taken its index (#230).
        const drum = drums[i]!;
        const keep =
          track === this.track && drumNumberOf(this.track, note.percussionArticulation) === drum;
        if (!keep) note.percussionArticulation = drumValueFor(this.track, drum);
        copy.addNote(note);
      } else if (to === "pitched") {
        note.string = NO_VALUE;
        note.fret = NO_VALUE;
        note.octave = Math.floor(pitch / 12);
        note.tone = pitch % 12;
        copy.addNote(note);
      } else if (
        from === "stringed" &&
        note.string <= this.stringCount &&
        this.fits(pitch, note.string)
      ) {
        // Same string, same pitch where possible (e.g. between two guitars).
        note.fret = pitch - this.openPitch(note.string);
        copy.addNote(note);
      } else {
        const string = this.freeStringFor(pitch, copy);
        if (string === null) return;
        note.octave = NO_VALUE;
        note.tone = NO_VALUE;
        note.string = string;
        note.fret = pitch - this.openPitch(string);
        copy.addNote(note);
      }
    });
    return copy;
  }

  private fits(pitch: number, string: number): boolean {
    const fret = pitch - this.openPitch(string);
    return fret >= 0 && fret <= MAX_FRET;
  }

  private freeStringFor(pitch: number, beat: Beat): number | null {
    for (let string = this.stringCount; string >= 1; string--) {
      if (this.fits(pitch, string) && !beat.hasNoteOnString(string)) return string;
    }
    return null;
  }
}
