/**
 * Copy, cut and delete over every track at once (#278): the time span of a selection, taken bar
 * by bar as a window of ticks from the start of the bar, so every track (hidden and drum tracks
 * included) and both voices are cut at the same place, whatever beats each one has.
 */
import { beatTicks, fillDurations, TOLERANCE } from "@/lib/score/bar-duration";
import { newBeat, type Beat, type Voice } from "@/lib/score/model";

/**
 * The part of one bar a span covers, in ticks from the start of the bar: beats that start at
 * `from` or later and before `to` are in it. `to` is Infinity for a bar covered to its end.
 */
export interface TickWindow {
  from: number;
  to: number;
}

/** A written beat of a voice and where it starts and ends, in ticks from the start of the bar. */
export interface TimedBeat {
  beat: Beat;
  start: number;
  end: number;
}

/** The written beats of a voice with their times. The placeholder of an empty voice has none. */
export function timeline(voice: Voice): TimedBeat[] {
  let at = 0;
  const line: TimedBeat[] = [];
  for (const beat of voice.beats) {
    if (beat.isEmpty) continue;
    const ticks = beatTicks(beat);
    line.push({ beat, start: at, end: at + ticks });
    at += ticks;
  }
  return line;
}

/** Where the beat at `index` of a voice starts, in ticks from the start of the bar. */
export function beatStart(voice: Voice, index: number): number {
  return voice.beats
    .slice(0, index)
    .reduce((sum, beat) => sum + (beat.isEmpty ? 0 : beatTicks(beat)), 0);
}

/**
 * The windows of a span from tick `startTick` of bar `startBar` to tick `endTick` of bar `endBar`
 * (exclusive), one per bar.
 */
export function spanWindows(
  startBar: number,
  startTick: number,
  endBar: number,
  endTick: number,
): TickWindow[] {
  const windows: TickWindow[] = [];
  for (let bar = startBar; bar <= endBar; bar++) {
    windows.push({
      from: bar === startBar ? startTick : 0,
      to: bar === endBar ? endTick : Infinity,
    });
  }
  return windows;
}

export const inWindow = ({ start }: TimedBeat, { from, to }: TickWindow): boolean =>
  start >= from - TOLERANCE && start < to - TOLERANCE;

/** The written beats of a voice inside a window. */
export function beatsInWindow(voice: Voice | undefined, window: TickWindow): Beat[] {
  return voice
    ? timeline(voice)
        .filter((t) => inWindow(t, window))
        .map((t) => t.beat)
    : [];
}

const rests = (ticks: number): Beat[] =>
  ticks > TOLERANCE
    ? fillDurations(ticks).map(({ duration, dots }) => newBeat(duration, dots))
    : [];

/**
 * Writes `beats` into a voice over a window, in place of the beats that start in it. The music
 * before and after keeps its time: a rest that reaches into the window is shortened to end where
 * the window starts, a gap before the window is filled with rests, and so is the time between the
 * pasted beats and the next beat after the window (or the end of what was replaced). Beats that
 * would run past the end of the bar are left out. Nothing is written for an empty `beats`.
 */
export function writeWindow(voice: Voice, window: TickWindow, beats: readonly Beat[]): void {
  if (beats.length === 0) return;
  const line = timeline(voice);
  const result: Beat[] = [];
  let at = 0;
  // How far the replaced music reached (a rest cut short at the window's start included).
  let reached = 0;
  for (const timed of line) {
    if (timed.start >= window.from - TOLERANCE) break;
    if (timed.end > window.from + TOLERANCE && timed.beat.notes.length === 0) {
      result.push(...rests(window.from - timed.start));
      at = window.from;
      reached = timed.end;
      continue;
    }
    result.push(timed.beat);
    at = timed.end;
  }
  result.push(...rests(window.from - at));
  at = Math.max(at, window.from);
  // The bar holds no more than its time signature: what does not fit is left out (a clip from a
  // longer bar pasted into a shorter one).
  const limit = voice.bar?.masterBar?.calculateDuration() ?? Infinity;
  for (const beat of beats) {
    const ticks = beatTicks(beat);
    if (at + ticks > limit + TOLERANCE) break;
    result.push(beat);
    at += ticks;
  }
  const replaced = line.filter((t) => inWindow(t, window));
  const after = line.filter((t) => t.start >= window.to - TOLERANCE);
  if (replaced.length > 0) reached = Math.max(reached, replaced.at(-1)!.end);
  // Up to the next beat after the window, or the end of what was replaced (within the bar).
  const tail = after.length > 0 ? after[0]!.start : Math.min(reached, limit);
  result.push(...rests(tail - at));
  result.push(...after.map((t) => t.beat));
  voice.beats.splice(0, voice.beats.length, ...result);
}
