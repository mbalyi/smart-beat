/**
 * The score editor's clipboard. Every open song has its own editor, but they share one clipboard,
 * so beats or bars copied in one tab can be pasted into another (#228).
 */
import type { TickWindow } from "@/lib/score/all-tracks";
import type { Beat, Track } from "@/lib/score/model";
import type { TrackKind } from "@/lib/score/music";

/** A copied beat, with the sounding pitch of each note (a detached note can't compute it). */
export interface CopiedBeat {
  beat: Beat;
  pitches: number[];
  /** The drum of each note (a drum number, whatever kit it came from), for drum tracks (#229). */
  drums: number[];
  /** The track the beat was copied from. */
  track: Track;
}

export interface ClipboardContent {
  /** The kind of track it was copied from: notes are converted when pasted elsewhere. */
  kind: TrackKind;
  /** Copied beats, one list per bar they came from. */
  bars: CopiedBeat[][];
  /**
   * Copied with Copy all tracks or Cut all tracks (#278): the music of every track over the same
   * time span. Paste puts each track's music back on the track with the same index.
   */
  allTracks?: AllTracksClip;
}

/** One track's part of an {@link AllTracksClip}. */
export interface AllTracksPart {
  /** The index of the track it was copied from. */
  track: number;
  /** The track's staff it was copied from (a grand staff has two); missing: the first. */
  staff?: number;
  kind: TrackKind;
  /** Per voice (voice 1, voice 2), the copied beats of each bar of the span. */
  voices: CopiedBeat[][][];
}

/** The music of every track over one time span (#278). */
export interface AllTracksClip {
  /** The bar the span started in. */
  bar: number;
  /** The part of each bar of the span that was copied, in ticks from the start of the bar. */
  windows: TickWindow[];
  tracks: AllTracksPart[];
}

/** Holds what was copied last. The beats are detached copies: pasting clones them again. */
export class EditorClipboard {
  private content: ClipboardContent | null = null;

  get(): ClipboardContent | null {
    return this.content;
  }

  set(content: ClipboardContent | null) {
    this.content = content;
  }

  clear() {
    this.content = null;
  }
}

/** The clipboard every editor of the app uses. */
export const sharedClipboard = new EditorClipboard();
