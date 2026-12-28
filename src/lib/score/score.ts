/**
 * Parsing Guitar Pro files into alphaTab's score model, plus the plain-data
 * summary the UI renders (so components never touch alphaTab types).
 */
import { AlphaTabError, importer, Settings, type model } from "@coderline/alphatab";

import { keepGp5DrumStrings } from "@/lib/score/drum-lines";
import { ScoreLoadError } from "@/lib/score/errors";
import {
  detectEncoding,
  encodeText,
  scoreStrings,
  setSourceEncoding,
  type EncodingChoice,
  type TextEncodingId,
} from "@/lib/score/encoding";
import { adoptLyrics } from "@/lib/score/lyrics";
import type { TrackKind } from "@/lib/score/music";
import type { TrackMix } from "@/lib/tauri";
import { setDrumTab } from "@/lib/score/drum-tab";
import { restoreKeyboardsOfFile } from "@/lib/score/keyboard-staves";
import { restoreNotationOfFile } from "@/lib/score/notation-entry";
import { applyAlphaTabFixes } from "@/lib/score/alphatab-fixes";

applyAlphaTabFixes();

export type Score = model.Score;

/** Which staves a track shows. `score` = standard notation. */
export type NotationView = "score-tab" | "score" | "tab";

export interface TrackView {
  notation: NotationView;
  /** Show rhythm (stems and beams) under the tablature. */
  rhythm: boolean;
}

export interface TrackSummary {
  index: number;
  name: string;
  isPercussion: boolean;
  /** Stringed tracks can show tablature; others only standard notation. */
  hasTablature: boolean;
  /** Tab can be shown: stringed tracks, and drums (as a drum tab with drum numbers). */
  canShowTab: boolean;
  kind: TrackKind;
  /** General MIDI program (0–127). */
  program: number;
  /** MIDI pitches of the strings, highest first (empty without strings). */
  tuning: number[];
  capo: number;
  /** The view saved in the file. */
  defaultView: TrackView;
  /** Mixer values saved in the file (or a new track's defaults). */
  mix: TrackMix;
}

export interface ScoreSummary {
  title: string;
  artist: string;
  tracks: TrackSummary[];
}

export interface LoadedScore {
  score: Score;
  summary: ScoreSummary;
  /** Guitar Pro 3–5 files: the encoding their text was read with. */
  encoding?: TextEncodingId;
}

/** Guitar Pro 3–5 files start with "FICHIER GUITAR PRO v…" (or "CLIPBOARD"). */
function isLegacyGuitarPro(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(1, 20));
  return head.startsWith("FICHIER GUITAR PRO") || head.startsWith("CLIPBOARD");
}

function loadWith(bytes: Uint8Array, encoding: TextEncodingId): Score {
  const settings = new Settings();
  settings.importer.encoding = encoding;
  return importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
}

/**
 * Reads a file; Guitar Pro 3–5 text is decoded with `choice`, or with the
 * encoding detected from the file's own strings (#53).
 */
function loadScore(
  bytes: Uint8Array,
  choice: EncodingChoice,
): { score: Score; encoding?: TextEncodingId } {
  if (!isLegacyGuitarPro(bytes)) {
    return { score: importer.ScoreLoader.loadScoreFromBytes(bytes, new Settings()) };
  }
  if (choice !== "auto") return { score: loadWith(bytes, choice), encoding: choice };
  // Windows-1252 keeps every byte: the stored strings can be rebuilt to look at them.
  const western = loadWith(bytes, "windows-1252");
  const encoding = detectEncoding(
    scoreStrings(western).map((text) => encodeText(text, "windows-1252").bytes),
  );
  return {
    score: encoding === "windows-1252" ? western : loadWith(bytes, encoding),
    encoding,
  };
}

/** Guitar Pro stores volume and balance as 0–16 (balance 8 = centre). */
const GP_MAX = 16;
const GP_CENTER = 8;

export const volumeFromGp = (volume: number) => clamp(volume / GP_MAX, 0, 1);
export const panFromGp = (balance: number) => clamp((balance - GP_CENTER) / GP_CENTER, -1, 1);
export const gpFromPan = (pan: number) => Math.round(GP_CENTER + clamp(pan, -1, 1) * GP_CENTER);

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Mixer values each track started with (from the file, or a new track's defaults). */
const START_MIX = new WeakMap<model.Track, TrackMix>();

const mixFromPlayback = (info: model.PlaybackInformation): TrackMix => ({
  volume: volumeFromGp(info.volume),
  pan: panFromGp(info.balance),
  mute: info.isMute,
  solo: info.isSolo,
});

/**
 * Takes a track under the mixer's control: remembers its volume, pan, mute and
 * solo as its starting mix, then sets it to full volume in the model, so the
 * mixer can range from silent to full whatever the file says.
 */
export function adoptTrack(track: model.Track): void {
  if (!START_MIX.has(track)) START_MIX.set(track, mixFromPlayback(track.playbackInfo));
  track.playbackInfo.volume = GP_MAX;
}

export function rememberMix(track: model.Track, mix: TrackMix): void {
  START_MIX.set(track, { ...mix });
}

/** The mix a track started with. */
export const trackMix = (track: model.Track): TrackMix =>
  START_MIX.get(track) ?? mixFromPlayback(track.playbackInfo);

function trackKindOf(track: model.Track, hasTablature: boolean): TrackKind {
  if (track.isPercussion || track.staves[0]?.isPercussion) return "drums";
  return hasTablature ? "stringed" : "pitched";
}

function summarizeTrack(track: model.Track): TrackSummary {
  const staff = track.staves[0];
  const hasTablature = !track.isPercussion && (staff?.tuning.length ?? 0) > 0;
  const showsTab = hasTablature && (staff?.showTablature ?? false);
  const showsScore = !hasTablature || (staff?.showStandardNotation ?? true);
  return {
    index: track.index,
    name: track.name.trim() || `Track ${track.index + 1}`,
    isPercussion: track.isPercussion,
    hasTablature,
    canShowTab: hasTablature || trackKindOf(track, hasTablature) === "drums",
    kind: trackKindOf(track, hasTablature),
    program: track.playbackInfo.program,
    tuning: hasTablature ? [...staff!.tuning] : [],
    capo: staff?.capo ?? 0,
    defaultView: {
      // Drum tracks open with their drum tab under the score, as in Guitar Pro (#53).
      notation:
        trackKindOf(track, hasTablature) === "drums"
          ? "score-tab"
          : showsTab && showsScore
            ? "score-tab"
            : showsTab
              ? "tab"
              : "score",
      rhythm: false,
    },
    mix: { ...trackMix(track) },
  };
}

/** The plain-data summary of a (possibly edited) score. */
export function summarizeScore(score: Score): ScoreSummary {
  return {
    title: score.title.trim(),
    artist: score.artist.trim(),
    tracks: score.tracks.map(summarizeTrack),
  };
}

/**
 * Parses a Guitar Pro file (GP3–GP7). Throws {@link ScoreLoadError} for files
 * alphaTab cannot read.
 *
 * Each track's file volume becomes its starting mixer value, and the track is
 * then set to full volume in the model: the mixer applies the level on top, so
 * it can range from silent to full whatever the file says.
 */
export function parseScore(bytes: Uint8Array, choice: EncodingChoice = "auto"): LoadedScore {
  let score: Score;
  let encoding: TextEncodingId | undefined;
  keepGp5DrumStrings();
  try {
    ({ score, encoding } = loadScore(bytes, choice));
  } catch (error) {
    const reason =
      error instanceof AlphaTabError ? "it is damaged or in an unsupported format" : String(error);
    throw new ScoreLoadError(`The file could not be read: ${reason}.`, { cause: error });
  }
  if (score.tracks.length === 0) {
    throw new ScoreLoadError("The file does not contain any tracks.");
  }

  restoreNotationOfFile(score, bytes);
  restoreKeyboardsOfFile(score, bytes);
  for (const track of score.tracks) {
    track.staves.forEach(hideNativeDrumTab);
    adoptTrack(track);
    adoptLyrics(track);
  }
  if (encoding) setSourceEncoding(score, encoding);
  return { score, summary: summarizeScore(score), ...(encoding && { encoding }) };
}

/**
 * alphaTab 1.9 gives a drum staff six strings of its own (before 1.9 it had none) and so draws
 * a tab for it whenever `showTablature` is on, which a Guitar Pro 3-5 file asks for: the notes'
 * lines, one number each (the fret is the line there), next to the drum tab of the mirror staff
 * (see drum-tab.ts). The drum staff never draws its own tab.
 */
export function hideNativeDrumTab(staff: model.Staff) {
  if (staff.isPercussion) staff.showTablature = false;
}

/**
 * Applies a {@link TrackView} to the track's staves (before rendering). A
 * drum track shows its tab through a mirror staff (see drum-tab.ts), which is
 * built or removed here; the drum staff itself is hidden for "tab".
 */
export function applyTrackView(track: model.Track, view: TrackView) {
  const drums = track.staves[0]?.isPercussion ?? false;
  if (drums) {
    setDrumTab(track.score, track, view.notation !== "score");
    hideNativeDrumTab(track.staves[0]!);
    track.staves[0]!.showStandardNotation = view.notation !== "tab";
    return;
  }
  for (const staff of track.staves) {
    const stringed = !track.isPercussion && staff.tuning.length > 0;
    staff.showTablature = stringed && view.notation !== "score";
    staff.showStandardNotation = !stringed || view.notation !== "tab";
  }
}
