/**
 * Adapter between the UI and alphaTab: renders a score into an element and
 * plays it with a SoundFont, with practice tools (loop, speed, metronome,
 * count-in) and what the editor needs (clicks, re-rendering after edits,
 * where beats and notes are drawn). Components talk to this class only, so
 * they can be tested without alphaTab (which needs a real browser to render
 * and play).
 */
import {
  AlphaTabApi,
  LayoutMode,
  midi,
  NotationElement,
  PlayerMode,
  PlayerOutputMode,
  ScrollMode,
  type Settings,
  StaveProfile,
  synth,
  TabRhythmMode,
} from "@coderline/alphatab";

import {
  barOccurrences,
  barPositionAtTick,
  engineExtras,
  type BarOccurrence,
  laneExtras,
} from "@/lib/audio/engine-config";
import { withLiveInput, type LiveInput } from "@/lib/audio/lane-monitor";
import {
  nearestPlacement,
  type PlacementRect,
  type PlacementSpot,
} from "@/lib/score/part-placement";
import { applyPalette, baseRenderSettings } from "@/lib/score/render-settings";
import type { ScoreTheme } from "@/lib/score/score-theme";
import {
  busMixes,
  clockSongFromMidi,
  NativeEngine,
  trackChannels,
  type EffectProblems,
  type MonitorInputChoice,
} from "@/lib/audio/native-engine";
import { concatSamples, type RenderedAudio } from "@/lib/export/wav";
import { playableDrumKey } from "@/lib/score/drum-map";
import { isStoredSoundFontId, storedKey } from "@/lib/score/soundfonts";
import { readStoredSoundFont } from "@/lib/tauri";
import {
  mirrorBeatOf,
  mirrorNoteOf,
  mirrorOf,
  realBeatOf,
  realNoteOf,
  pruneMirrors,
  removeMirrorNotes,
} from "@/lib/score/drum-tab";
import { DRUM_TAB_LINES, drumLineAtY, tabLineAtY } from "@/lib/score/drum-lines";
import {
  approximateSilentEffects,
  playSlursLegato,
  remapSilentDrums,
} from "@/lib/score/effect-sound";
import type { BarSpan } from "@/lib/audio-lanes/bar-bounds";
import type { Beat, Note } from "@/lib/score/model";
import {
  playClick,
  playCountInClicks,
  primeClickAudio,
  SongTimeline,
  type ClickRun,
} from "@/lib/audio/count-in-clicks";
import { tempoMap, tickToMs, type TempoMap } from "@/lib/audio/tempo-map";
import type { ClickSoundId, LoopRange } from "@/lib/score/practice";
import { applyTrackView, gpFromPan, type Score, type TrackView } from "@/lib/score/score";
import { tempoAt } from "@/lib/score/structure";
import {
  createCursorHandler,
  Delayer,
  measureLatency,
  outputLatencyMs,
  readSyncOffset,
  type LatencyInfo,
} from "@/lib/score/sync";
import { applyInterpretation } from "@/lib/score/interpretation";
import { LanePlayback } from "@/lib/score/lane-playback";
import { nativeEngineAvailable } from "@/lib/audio/engine-preference";
import {
  FOCUS_CUT_DB,
  focusTrims,
  heardMix,
  isAudible,
  trackInterpretation,
} from "@/lib/score/mixer";
import {
  renderEngineAudio,
  type SourceInfo,
  type SourceLocation,
  type EngineMeters,
  type MixerSettings,
  type MonitorStatus,
} from "@/lib/tauri";

const { PlayerState, PlaybackRange } = synth;

/** MIDI channel 10, where General MIDI plays drums (0-based). */
const PERCUSSION_CHANNEL = 9;
/** A channel the songs leave free (the last), for the tuner's reference notes. */
const REFERENCE_CHANNEL = 15;

/** Sample rate of exported audio, and how much sound is rendered at a time (ms). */
const EXPORT_SAMPLE_RATE = 44_100;
const EXPORT_CHUNK_MS = 1_000;

/** A rectangle in the score's coordinates (pixels from the top left of the notation). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One note's mark on one staff: where it is drawn and which kind of staff it is on. */
export interface NoteRect {
  rect: Rect;
  /** `tab`: the fret number (or the drum tab); `score`: the notehead on the standard staff. */
  staff: "tab" | "score";
}

/** Bounds of a beat on each rendered staff: the standard notation or the tab. */
interface StaffBounds<T> {
  bounds: T;
  staff: NoteRect["staff"];
}

/**
 * Tells which kind of staff each of a beat's bounds belongs to. A model staff that shows both the
 * notation and the tab is drawn as two staves, the notation above the tab.
 */
function withStaffKinds<T extends { barBounds: { visualBounds: { y: number } } }>(
  beat: Beat,
  found: T[],
): StaffBounds<T>[] {
  const staff = beat?.voice?.bar?.staff;
  if (!staff?.showTablature) return found.map((bounds) => ({ bounds, staff: "score" }));
  if (!staff.showStandardNotation || found.length < 2) {
    return found.map((bounds) => ({ bounds, staff: "tab" }));
  }
  const top = Math.min(...found.map((b) => b.barBounds.visualBounds.y));
  return found.map((bounds) => ({
    bounds,
    staff: bounds.barBounds.visualBounds.y === top ? "score" : "tab",
  }));
}

export type Layout = "page" | "horizontal";

export interface PlaybackPosition {
  currentMs: number;
  endMs: number;
  /** Tempo at the current position (follows tempo changes in the score). */
  bpm: number;
}

export interface ScorePlayerCallbacks {
  onRenderingChange?: (rendering: boolean) => void;
  /** Playback is possible (SoundFont and song loaded). */
  onReadyChange?: (ready: boolean) => void;
  onPlayingChange?: (playing: boolean) => void;
  onPositionChange?: (position: PlaybackPosition) => void;
  /** Index of the bar being played (or clicked). */
  onBarChange?: (barIndex: number) => void;
  /**
   * Where playback is, as a fractional bar (1.5: halfway through the second bar), many times a
   * second: the playhead in the track lanes.
   */
  onBarPosition?: (bar: number) => void;
  /**
   * Instrument sounds failed to load. `previousKept`: the sounds in use before
   * the switch still play (the download failed), so nothing needs reloading.
   */
  onSoundFontError?: (error: Error, details: { previousKept: boolean }) => void;
  onError?: (error: Error) => void;
  /** Beats of the shown track being played (or clicked while paused). */
  onActiveBeatsChange?: (beats: Beat[]) => void;
  /** A beat (and the note, if any) was clicked. `extend`: with Shift held. */
  onBeatClick?: (target: {
    beat: Beat;
    note: Note | null;
    extend: boolean;
    /** A click on the drum tab: the line clicked (1 = bottom), written on or not (#228). */
    line?: number | null;
  }) => void;
  /** The mouse was dragged onto another beat after a click. */
  onBeatDrag?: (beat: Beat) => void;
  /** Rendering finished: beat and note positions are up to date. */
  onRendered?: () => void;
  /** Bars dragged across in the score (the range to loop), or null when cleared. */
  onRangeSelect?: (range: LoopRange | null) => void;
  /** Playback reached the end of the loop and starts it again. */
  onLoopRestart?: () => void;
  /** Native engine only: peak levels of each track and the master while playing. */
  onMeters?: (meters: EngineMeters) => void;
  /** Native engine only: a sound crashed, so every effect was switched off and playback stopped. */
  onEngineFault?: () => void;
  /** Practice together: a click tried to move the cursor while the song plays (it was ignored). */
  onSeekBlocked?: () => void;
  /** Native engine only: effect blocks that cannot run (per track, and the master's). */
  onEffectProblems?: (problems: EffectProblems) => void;
  /** Native engine: the bars in playback order (after every MIDI load), for the audio track. */
  onOccurrences?: (occurrences: BarOccurrence[]) => void;
  /** Native engine: the monitor track's input opened, closed or failed (null: no monitor). */
  onMonitorStatus?: (status: MonitorStatus | null) => void;
}

/**
 * Who makes the sound: alphaTab's synthesizer in the webview, or the native
 * engine with effect chains (desktop app only, ADR 0003).
 */
export type AudioEngineKind = "alphatab" | "native";

/** The tracks stacked in the continuous view (#157): score indexes in display order, each with its notation. */
export interface TrackStack {
  indexes: number[];
  views: TrackView[];
}

export interface ScorePlayerOptions {
  /** Where the notation is drawn. */
  element: HTMLElement;
  /** Scrolled to keep the cursor in view. */
  scrollElement: HTMLElement;
  score: Score;
  trackIndex: number;
  view: TrackView;
  layout: Layout;
  /** Tracks shown together in the continuous layout (default: only `trackIndex`). */
  stack?: TrackStack;
  mix: MixerSettings;
  soundFontUrl: string;
  reducedMotion?: boolean;
  /** Default: alphaTab. */
  audioEngine?: AudioEngineKind;
  /**
   * With the SoundFonts synthesizer, the native engine plays the audio lanes next to it (hybrid
   * playback). Default: yes in the desktop app. `false`: lanes are not played here.
   */
  lanes?: boolean;
  /** The score's colours (#83); default: light. */
  theme?: ScoreTheme;
  /** The audio input the monitor track plays (default: the system's default, first channel). */
  monitorInput?: MonitorInputChoice;
}

const LAYOUT_MODES: Record<Layout, LayoutMode> = {
  page: LayoutMode.Page,
  horizontal: LayoutMode.Horizontal,
};

const rhythmMode = (view: TrackView) =>
  view.rhythm ? TabRhythmMode.ShowWithBars : TabRhythmMode.Hidden;

/** SF2 and SF3 files are RIFF containers of type `sfbk`. */
export function isSoundFont(bytes: Uint8Array): boolean {
  const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  return bytes.length >= 12 && text(0, 4) === "RIFF" && text(8, 12) === "sfbk";
}

async function downloadSoundFont(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`The instrument sounds could not be downloaded (${response.status}).`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  // A missing file can come back as the app's index.html from a dev server.
  if (!isSoundFont(bytes)) throw new Error(`${url} is not a SoundFont.`);
  return bytes;
}

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

function createSettings(options: ScorePlayerOptions): Settings {
  const settings = baseRenderSettings();
  settings.display.layoutMode = LAYOUT_MODES[options.layout];
  settings.display.staveProfile = StaveProfile.Default; // per-staff flags decide
  settings.notation.rhythmMode = rhythmMode(options.view);
  // With the native engine alphaTab only follows its clock (external media).
  settings.player.playerMode =
    options.audioEngine === "native"
      ? PlayerMode.EnabledExternalMedia
      : PlayerMode.EnabledSynthesizer;
  // Synthesize in a worker and play through an AudioWorklet, off the main
  // thread, with alphaTab's default 500 ms buffer, so rendering, scrolling or
  // UI updates can't make the audio stutter.
  settings.player.outputMode = PlayerOutputMode.WebAudioAudioWorklets;
  settings.player.bufferTimeInMilliseconds = 500;
  // Loaded by ScorePlayer.setSoundFont (see there), not by alphaTab.
  settings.player.soundFont = null;
  settings.player.scrollElement = options.scrollElement;
  settings.player.scrollMode = ScrollMode.Continuous;
  settings.player.enableCursor = true;
  settings.player.enableAnimatedBeatCursor = !options.reducedMotion;
  settings.player.nativeBrowserSmoothScroll = !options.reducedMotion;
  // Clicking a beat moves the playback cursor there ("start from here").
  settings.player.enableUserInteraction = true;
  applyPalette(settings, options.theme ?? "light");
  return settings;
}

/** Edits closer together than this share one MIDI regeneration (ms). */
const MIDI_DEBOUNCE_MS = 250;
/** How long a shared start waits for the MIDI of an edit to load, and how often it looks. */
const PREPARE_START_TIMEOUT_MS = 3000;
const PREPARE_START_POLL_MS = 20;

export class ScorePlayer {
  private readonly api: AlphaTabApi;
  private readonly score: Score;
  private readonly callbacks: ScorePlayerCallbacks;
  /** Where the notation is drawn, and the scrolled region around it. */
  private readonly surface: HTMLElement;
  private readonly scroller: HTMLElement;
  private trackIndex: number;
  private layout: Layout;
  private stack: number[] = [];
  private stackViews: TrackView[] = [];
  private mix: MixerSettings;
  private ready = false;
  /**
   * Whether playback is (or is about to be) running. Set as soon as we ask
   * alphaTab to play or pause, because its state event arrives later; a
   * SoundFont switch right after Play must still know to continue.
   */
  private playing = false;
  private destroyed = false;
  /** What the audio output reports about its delay (measured when playback first starts). */
  private latencyInfo: LatencyInfo = {};
  private latencyMeasured = false;
  /**
   * alphaTab's position events come when sound is handed to the audio graph,
   * not when it is heard: what the UI shows while playing is delayed by the
   * output latency (see lib/score/sync.ts).
   */
  /** Plays the audio lanes with the native engine while alphaTab plays the notes (hybrid). */
  private readonly lanePlayback: LanePlayback | null;
  private readonly delayer = new Delayer(() => (this.playing ? this.outputDelayMs() : 0));
  /** How long after the player hands over sound it is heard: the cursor is delayed by it (ms). */
  private outputDelayMs(): number {
    return this.engine
      ? Math.max(0, readSyncOffset())
      : outputLatencyMs(this.latencyInfo, readSyncOffset());
  }

  /** The same delay in seconds, for Record to Tab: the click is heard this long after it starts. */
  outputLatencySeconds(): number {
    return this.outputDelayMs() / 1000;
  }

  private lastPosition: PlaybackPosition | null = null;
  private lastBar = -1;
  /** Where (and whether) to continue once a new SoundFont is loaded. */
  private resume: { tick: number; play: boolean } | null = null;
  /** Increases with every SoundFont request, so only the latest one is loaded. */
  private soundFontRequest = 0;
  /**
   * The MIDI must be regenerated (pan or music changed) during playback: done
   * at the next pause, never mid-song.
   */
  private midiPending = false;
  /** A regenerated MIDI is loading: the song cannot start on time until alphaTab is ready again. */
  private midiBusy = false;
  /** Bars to loop, or null. Applied once the MIDI is loaded. */
  private loop: LoopRange | null = null;
  /** Set while the adapter itself changes the playback range. */
  private settingRange = false;
  /**
   * The range the adapter last set. alphaTab's synthesizer (in a worker)
   * reports it back later, which must not count as the user's selection.
   */
  private appliedRange: { startTick: number; endTick: number } | null = null;
  /** Suppresses "Rendering…" for re-renders after edits. */
  private quietRender = false;
  private renderStartedAt = 0;
  /** A draw is under way: the bounds are the previous draw's until it is done. */
  private drawing = false;
  private editing = false;
  /** Shift was held on the last pointer press in the score. */
  private shiftDown = false;
  /** Where the pointer last pressed or moved in the score, in the drawing's pixels. */
  private pointerX: number | null = null;
  private pointerY: number | null = null;
  /** A SoundFont is loaded in the synthesizer (none right after a reset). */
  private hasSounds = false;
  private readonly synthReady: Promise<void>;
  private readonly soundFontErrors = new WeakSet<Error>();
  /** The native engine, when it makes the sound (null: alphaTab's synthesizer). */
  private readonly engine: NativeEngine | null;
  /** alphaTab has the MIDI and is ready (native engine: waits for the engine's sounds too). */
  private alphaTabReady = false;

  constructor(options: ScorePlayerOptions, callbacks: ScorePlayerCallbacks = {}) {
    this.score = options.score;
    this.trackIndex = options.trackIndex;
    this.layout = options.layout;
    this.surface = options.element;
    this.scroller = options.scrollElement;
    if (options.stack) this.applyStack(options.stack);
    this.mix = options.mix;
    this.monitorInput = options.monitorInput ?? { device: null, channel: 0 };
    this.theme = options.theme ?? "light";
    this.callbacks = callbacks;

    // Pan is part of the generated MIDI, so it must be in the model before playback.
    this.applyPans(options.mix);
    this.applyView(options.view);

    this.api = new AlphaTabApi(options.element, createSettings(options));
    this.engine =
      options.audioEngine === "native"
        ? new NativeEngine({
            onMeters: (meters) => callbacks.onMeters?.(meters),
            onFault: () => callbacks.onEngineFault?.(),
            onMonitorStatus: (status) => callbacks.onMonitorStatus?.(status),
            onError: (error) => callbacks.onError?.(error),
            // The engine starts loops again by itself and reports them (#83).
            onLoops: (count) => {
              if (!this.loop) return;
              for (let i = 0; i < count; i++) callbacks.onLoopRestart?.();
            },
          })
        : null;
    if (this.engine) {
      const output = this.api.player?.output as synth.IExternalMediaSynthOutput | undefined;
      if (output) this.engine.attach(output);
    }
    // Hybrid playback: alphaTab's synthesizer plays the notes, the native engine only the lanes.
    this.lanePlayback =
      !this.engine && options.lanes !== false && nativeEngineAvailable()
        ? new LanePlayback({
            // The audio's own latency: the user's sync offset moves the cursor, not the sound.
            synthLatencyMs: () => outputLatencyMs(this.latencyInfo, 0),
            fetchSoundFont: downloadSoundFont,
            onError: (error) => callbacks.onError?.(error),
            onMeters: (meters) => callbacks.onMeters?.(meters),
          })
        : null;
    // The native engine reports what is heard (its output latency is already
    // taken off): only the user's offset is added.
    this.api.customCursorHandler = createCursorHandler(this.delayer, !options.reducedMotion);
    // alphaTab scrolls the view as the cursor moves: delay that too, so the
    // view follows what is heard (the delay is 0 while paused, e.g. for seeks).
    // In edit mode, while the song is not playing, the view belongs to the editor: alphaTab
    // scrolls to the start of the playback cursor's bar (or line) after every render, so each
    // edit would move the view away from the note being edited (#228). The score view keeps the
    // edit cursor in sight itself, and only when it would leave the view.
    const ui = this.api.uiFacade as unknown as {
      scrollToY: (...args: unknown[]) => void;
      scrollToX: (...args: unknown[]) => void;
    };
    for (const method of ["scrollToY", "scrollToX"] as const) {
      const original = ui[method].bind(ui);
      ui[method] = (...args: unknown[]) => {
        if (this.editing && !this.playing) return;
        this.delayer.run(() => original(...args));
      };
    }
    // alphaTab reports clicked beats without the mouse event: remember Shift.
    options.element.addEventListener(
      "pointerdown",
      (event) => {
        this.shiftDown = event.shiftKey;
        this.rememberPointer(options.element, event);
      },
      { capture: true },
    );
    // A drag reports beats without the mouse event too.
    options.element.addEventListener(
      "pointermove",
      (event) => {
        if (event.buttons !== 0) this.rememberPointer(options.element, event);
      },
      { capture: true },
    );
    // alphaTab ignores SoundFonts sent before its synthesizer is ready.
    this.synthReady = new Promise((resolve) => this.api.player?.ready.on(() => resolve()));
    this.subscribe();
    this.hasMirror = this.score.tracks.some((t) => mirrorOf(t) !== null);
    this.api.settings.notation.elements.set(NotationElement.GuitarTuning, !this.hasMirror);
    this.api.renderScore(this.score, this.shownIndexes());
    void this.setSoundFont(options.soundFontUrl);
  }

  private subscribe() {
    const { api, callbacks } = this;
    api.renderStarted.on(() => {
      this.drawing = true;
      this.renderStartedAt = performance.now();
      if (!this.quietRender) callbacks.onRenderingChange?.(true);
    });
    api.renderFinished.on(() => {
      this.drawing = false;
      if (!this.quietRender) callbacks.onRenderingChange?.(false);
      this.quietRender = false;
    });
    api.postRenderFinished.on(() => {
      const took = performance.now() - this.renderStartedAt;
      if (took > 500) console.info(`[perf] render took ${Math.round(took)} ms`);
      // alphaTab only redraws the loop highlight when clicks select ranges.
      if (this.loop && this.editing) this.highlightLoop();
      callbacks.onRendered?.();
      for (const listener of this.layoutListeners) listener();
    });
    api.playerStateChanged.on((e) => {
      this.playing = e.state === PlayerState.Playing;
      if (!this.playing) this.songTimeline.reset();
      if (this.lanePlayback) {
        if (this.playing) this.lanePlayback.play(api.tickPosition, api.playbackSpeed);
        else this.lanePlayback.pause();
      }
      if (!this.playing) this.once = null;
      if (this.seekLocked) this.updateInteraction();
      if (this.playing && !this.latencyMeasured && !this.engine) {
        this.latencyMeasured = true;
        void measureLatency().then((info) => {
          if (!this.destroyed) this.latencyInfo = info;
        });
      }
      callbacks.onPlayingChange?.(this.playing);
      if (!this.playing && this.midiPending) {
        this.midiPending = false;
        this.reloadMidi();
      }
    });
    // Also fires when a MIDI file is loaded (with the song length). Don't use
    // `midiLoaded`: in alphaTab 1.8.4 subscribing to it once the worker synth
    // exists recursed forever (AlphaSynthWebWorkerApi.loadedMidiInfo; fixed in 1.9.0,
    // but this event carries all we need).
    api.playerPositionChanged.on((e) => {
      // As it arrives (not delayed like the cursor): the metronome clicks are placed by it.
      if (this.playing) this.songTimeline.note(e.currentTime, performance.now(), api.playbackSpeed);
      this.lanePlayback?.position(e.currentTick, this.playing);
      this.stopAfterOnce(e.currentTick);
      this.delayer.run(() => {
        this.reportPosition(e.currentTime, e.endTime, e.modifiedTempo || e.originalTempo);
        this.reportBarPosition(e.currentTick);
      });
    });
    // alphaTab leaves slap, pop, tapping, pick strokes and wah silent: make them
    // audible in the MIDI it just generated (its tick lookup is ready by now).
    api.midiLoad.on((file) => {
      const song = clockSongFromMidi(file);
      this.clickTempo = tempoMap(song.division, song.tempos);
      const lookup = api.tickCache;
      if (lookup) {
        approximateSilentEffects(file, lookup);
        playSlursLegato(file, lookup); // slurs (#273): alphaTab plays them like any notes
      }
      remapSilentDrums(file); // the SoundFont has no sample for some drum numbers
      removeMirrorNotes(file); // the drum tab's mirror staff is silent
      applyInterpretation(
        file,
        this.score,
        lookup ?? null,
        this.mix.tracks.map((_, i) => trackInterpretation(this.mix, i)),
        trackChannels(this.score),
      );
      if (this.engine) {
        // Automation, sound switches and sync points are placed on the bars
        // as they are played (repeats included).
        this.occurrences = barOccurrences(this.score, lookup ?? null);
        callbacks.onOccurrences?.(this.occurrences);
        this.engine.prepare(engineExtras(this.mix, this.occurrences, this.monitorInput));
        this.engine
          .loadSong(file, trackChannels(this.score))
          .then(() => this.applyExtras(this.mix))
          .catch((error: unknown) => callbacks.onError?.(asError(error)));
      } else if (this.lanePlayback) {
        this.occurrences = barOccurrences(this.score, lookup ?? null);
        this.lanePlayback
          .load(file, laneExtras(this.mix, this.occurrences))
          .catch((error: unknown) => callbacks.onError?.(asError(error)));
      }
    });
    api.playedBeatChanged.on((beat) =>
      this.delayer.run(() => this.reportBar(beat.voice.bar.index)),
    );
    api.activeBeatsChanged.on((e) => {
      if (this.playing) {
        this.delayer.run(() => callbacks.onActiveBeatsChange?.(this.ownBeats(e.activeBeats)));
      }
    });
    // playedBeatChanged only fires during playback; a click moves the cursor while paused too.
    api.beatMouseDown.on((clicked) => {
      // A click on the drum tab is a click on the drum beat it shows.
      const beat = this.beatUnderPointer() ?? realBeatOf(clicked);
      if (this.seekLocked && this.playing) {
        // Practice together: nobody moves the cursor while the song plays (the two computers
        // would play different places). A click still selects a beat for editing.
        callbacks.onSeekBlocked?.();
      } else {
        this.delayer.clear(); // the click moves the cursor: what waits belongs to the old position
        this.reportBar(beat.voice.bar.index);
        if (this.editing) this.seekToBeat(beat);
      }
      if (!this.playing) callbacks.onActiveBeatsChange?.(this.ownBeats([beat]));
      // The note (if any) is reported right after the beat: wait for it.
      const extend = this.shiftDown;
      this.clickedNote = null;
      // The line comes from the height of the click, not from which staff's beat was reported:
      // alphaTab picks the beat by x alone among all the staves of a line, so with "Score + tab"
      // a click on the tab strip reports the drum staff's beat drawn at the same x (#228).
      // A click on the drum staff itself is too far above the tab strip to find a line there.
      // A guitar tab has its string lines in the beat's own tab staff.
      const line = this.drumLineAt(beat, this.pointerY) ?? this.stringLineAt(beat, this.pointerY);
      queueMicrotask(() => callbacks.onBeatClick?.({ beat, note: this.clickedNote, extend, line }));
    });
    api.noteMouseDown.on((note) => {
      this.clickedNote = realNoteOf(note);
    });
    // Dragging selects beats in both modes (alphaTab also highlights the range outside edit mode).
    api.beatMouseMove.on((beat) =>
      callbacks.onBeatDrag?.(this.beatUnderPointer() ?? realBeatOf(beat)),
    );
    api.midiEventsPlayed?.on((e) => {
      const click = this.ownClick;
      if (!click) return;
      for (const event of e.events) {
        const tick = event as { isMetronome?: boolean; metronomeNumerator?: number; tick?: number };
        if (!tick.isMetronome) continue;
        const heardAt = tick.tick === undefined ? undefined : this.clickHeardAt(tick.tick);
        playClick(click.sound, tick.metronomeNumerator === 0, click.volume, heardAt);
      }
    });
    api.playbackRangeChanged.on((e) => this.onPlaybackRangeChanged(e.playbackRange));
    api.playerFinished.on(() => {
      // The native engine reports its own loops (see onLoops).
      if (this.loop && !this.engine) callbacks.onLoopRestart?.();
    });
    // alphaTab reports SoundFont failures through `error` too: report them once.
    api.error.on((error) => {
      queueMicrotask(() => {
        if (!this.soundFontErrors.has(error)) callbacks.onError?.(error);
      });
    });

    const player = api.player;
    if (!player) return;
    // alphaTab resets the channel volumes of the shown track when playback
    // becomes ready. This handler is registered after alphaTab's own, so the
    // mixer is applied last. It also runs again after every MIDI or SoundFont reload.
    player.readyForPlayback.on(() => {
      this.alphaTabReady = true;
      this.midiBusy = false;
      // The native engine's sounds load separately (see setSoundFont).
      if (this.engine && !this.engine.soundFont) return;
      this.hasSounds = true;
      this.applyMix(null, this.mix);
      this.applyLoop();
      const resume = this.resume;
      this.resume = null;
      if (resume) api.tickPosition = resume.tick;
      this.setReady(true);
      if (resume?.play) {
        this.playing = true;
        api.play();
      }
    });
    player.soundFontLoadFailed.on((error) => {
      this.soundFontErrors.add(error);
      callbacks.onSoundFontError?.(error, { previousKept: false });
    });
  }

  private clickedNote: Note | null = null;

  /** The beats that belong to the shown track (drum-tab beats as their drum beats). */
  private ownBeats(beats: readonly Beat[]): Beat[] {
    return [...new Set(beats.map(realBeatOf))].filter(
      (beat) => beat.voice.bar.staff.track === this.track,
    );
  }

  /** The drum tab's mirror staff exists (its beats must be in the MIDI's tick lookup). */
  private hasMirror = false;

  /**
   * After the view changed: the tuning label means nothing on a drum tab, and
   * a mirror staff that appeared or went away needs a new MIDI (for the cursor).
   */
  private afterViewChange() {
    const mirror = this.score.tracks.some((t) => mirrorOf(t) !== null);
    this.api.settings.notation.elements.set(NotationElement.GuitarTuning, !mirror);
    this.api.updateSettings();
    if (mirror !== this.hasMirror) {
      this.hasMirror = mirror;
      this.regenerateMidi();
    }
  }

  private setReady(ready: boolean) {
    if (this.ready === ready) return;
    this.ready = ready;
    this.callbacks.onReadyChange?.(ready);
  }

  private reportPosition(currentMs: number, endMs: number, bpm: number) {
    // While new sounds or a regenerated MIDI load, alphaTab reports position 0;
    // the real one comes back once playback is ready again.
    if (this.resume) return;
    this.heard = { ms: currentMs, at: performance.now() };
    const next = { currentMs, endMs, bpm: Math.round(bpm * 10) / 10 }; // tempos can have decimals
    const last = this.lastPosition;
    // Position events arrive many times a second; the UI shows whole seconds.
    const changed =
      !last ||
      Math.floor(last.currentMs / 1000) !== Math.floor(next.currentMs / 1000) ||
      Math.floor(last.endMs / 1000) !== Math.floor(next.endMs / 1000) ||
      last.bpm !== next.bpm;
    this.lastPosition = next;
    if (changed) this.callbacks.onPositionChange?.(next);
  }

  private reportBarPosition(tick: number) {
    if (this.resume) return; // alphaTab reports 0 while sounds or the MIDI reload
    const passes =
      this.occurrences.length > 0 ? this.occurrences : barOccurrences(this.score, null);
    this.callbacks.onBarPosition?.(barPositionAtTick(passes, tick));
  }

  private reportBar(index: number) {
    if (index === this.lastBar) return;
    this.lastBar = index;
    this.callbacks.onBarChange?.(index);
  }

  private get track() {
    return this.score.tracks[this.trackIndex]!;
  }

  private applyView(view: TrackView) {
    applyTrackView(this.track, view);
    this.syncStack();
  }

  /** Keeps the stack (the notation of each stacked track is applied by `syncStack`). */
  private applyStack(stack: TrackStack | undefined) {
    this.stack = stack?.indexes ?? [];
    this.stackViews = stack?.views ?? [];
  }

  /**
   * Gives each drawn track its own notation, each drum track its own drum tab, and drops the drum
   * tab of the tracks that are not drawn. Per track: showing one never changes another (#157).
   */
  private syncStack() {
    const shown = this.shownIndexes();
    if (shown.length > 1) {
      this.stack.forEach((index, i) => {
        const track = this.score.tracks[index];
        const view = this.stackViews[i];
        if (track && view && index !== this.trackIndex) applyTrackView(track, view);
      });
    }
    pruneMirrors(this.score, this.shownTracks());
  }

  /** Several tracks are drawn one under another in the continuous layout only. */
  private shownIndexes(): number[] {
    return this.layout === "horizontal" && this.stack.length > 1 ? this.stack : [this.trackIndex];
  }

  private shownTracks() {
    return this.shownIndexes().flatMap((i) => {
      const track = this.score.tracks[i];
      return track ? [track] : [];
    });
  }

  /** Writes pan values into the model. Returns whether any changed. */
  private applyPans(mix: MixerSettings): boolean {
    let changed = false;
    mix.tracks.forEach((trackMix, index) => {
      const info = this.score.tracks[index]?.playbackInfo;
      const balance = gpFromPan(trackMix.pan);
      if (info && info.balance !== balance) {
        info.balance = balance;
        changed = true;
      }
    });
    return changed;
  }

  /** Sends the mix to the synthesizer. With `previous`, only what changed. */
  private applyMix(previousSaved: MixerSettings | null, nextSaved: MixerSettings) {
    const { api } = this;
    // What is heard: the practice mode on top of the saved mix (#83).
    const previous = previousSaved && heardMix(previousSaved);
    const next = heardMix(nextSaved);
    const cut = this.focusCutDb;
    if (previous?.master !== next.master) api.masterVolume = next.master;
    this.applyLaneMix(next);
    if (this.engine) {
      this.engine.setMix(busMixes(next, focusTrims(next, cut)));
      this.applyExtras(next);
      return;
    }
    // alphaTab's synthesizer cannot boost: the focus switch only turns the others down.
    const trims = focusTrims(next, cut).map((db) => Math.min(1, 10 ** (db / 20)));
    const previousTrims = previous
      ? focusTrims(previous, this.appliedCutDb).map((db) => Math.min(1, 10 ** (db / 20)))
      : [];
    this.appliedCutDb = cut;
    next.tracks.forEach((trackMix, index) => {
      const track = this.score.tracks[index];
      if (!track) return;
      const before = previous?.tracks[index];
      const volume = trackMix.volume * (trims[index] ?? 1);
      const volumeBefore = before ? before.volume * (previousTrims[index] ?? 1) : undefined;
      if (volumeBefore !== volume) api.changeTrackVolume([track], volume);
      if (before?.mute !== trackMix.mute) api.changeTrackMute([track], trackMix.mute);
      if (before?.solo !== trackMix.solo) api.changeTrackSolo([track], trackMix.solo);
    });
  }

  /** Hybrid playback: the lanes and the master volume go to the engine that plays the lanes. */
  private applyLaneMix(next: MixerSettings) {
    const lanes = this.lanePlayback;
    if (!lanes) return;
    if (this.occurrences.length === 0) this.occurrences = barOccurrences(this.score, null);
    lanes.setMasterVolume(next.master);
    lanes
      .configure(laneExtras(this.mix, this.occurrences))
      .catch((error: unknown) => this.callbacks.onError?.(asError(error)));
  }

  /** Native engine: every pass through a bar (ticks), from the last generated MIDI. */
  private occurrences: BarOccurrence[] = [];

  /**
   * Native engine: sends effect chains and sounds, automation, EQ, drum
   * mixes, master pan and the audio track. Only what changed is sent, so
   * turning a knob updates one block.
   */
  private applyExtras(mix: MixerSettings) {
    const engine = this.engine;
    if (!engine) return;
    if (this.occurrences.length === 0) this.occurrences = barOccurrences(this.score, null);
    engine
      .configure(
        engineExtras(withLiveInput(mix, this.liveInput), this.occurrences, this.monitorInput),
      )
      .then((problems) => this.callbacks.onEffectProblems?.(problems))
      .catch((error: unknown) => this.callbacks.onError?.(asError(error)));
  }

  /** Regenerates the MIDI (needed for pan) without losing the playback position. */
  private reloadMidi() {
    const { api } = this;
    // alphaTab rewinds to 0 while it loads the new MIDI: return to this
    // position (and hide the rewind) once it is ready again. A pending
    // SoundFont switch already knows where to continue. Whether to play is our
    // own flag: alphaTab reports a pause late, so right after one (an edit
    // straight after pausing) it would still say "playing".
    // Kept locally: loading the MIDI can finish (and clear `resume`) at once.
    const resume = (this.resume ??= { tick: api.tickPosition, play: this.playing });
    this.midiBusy = true;
    api.loadMidiForScore();
    api.tickPosition = resume.tick;
  }

  showTrack(trackIndex: number, view: TrackView, stack?: TrackStack) {
    const track = this.score.tracks[trackIndex];
    if (!track) return;
    this.trackIndex = trackIndex;
    this.applyStack(stack);
    // alphaTab draws the previous track's tuning over a drum tab shown straight
    // from another track (seen in 1.8.4, still there in 1.9.0). Showing the drum track's score first,
    // then its drum tab, draws it correctly (#53).
    const drumTab = (track.staves[0]?.isPercussion ?? false) && view.notation !== "score";
    const first = drumTab ? { ...view, notation: "score" as const } : view;
    this.applyView(first);
    this.api.settings.notation.rhythmMode = rhythmMode(first);
    this.afterViewChange();
    this.api.renderTracks(this.shownTracks());
    if (drumTab) this.setView(view);
  }

  /** Changes the notation of the shown track. */
  setView(view: TrackView) {
    this.applyView(view);
    this.api.settings.notation.rhythmMode = rhythmMode(view);
    this.afterViewChange();
    this.api.render();
  }

  setLayout(layout: Layout) {
    this.layout = layout;
    this.syncStack();
    this.api.settings.display.layoutMode = LAYOUT_MODES[layout];
    this.api.updateSettings();
    if (this.stack.length > 1) this.api.renderTracks(this.shownTracks());
    else this.api.render();
  }

  /** Changes which tracks are stacked (continuous layout) without moving the active one. */
  setStack(stack: TrackStack) {
    const before = this.shownIndexes().join();
    this.applyStack(stack);
    this.syncStack();
    if (this.shownIndexes().join() === before) return;
    this.afterViewChange();
    this.api.updateSettings();
    this.api.renderTracks(this.shownTracks());
  }

  /**
   * Volume, mute, solo and master apply instantly. Pan is baked into the MIDI,
   * and regenerating it cuts off ringing notes, so during playback it is
   * applied at the next pause or stop instead.
   */
  /** How far the focus turns the other tracks down (dB, at most 0). */
  private focusCutDb = FOCUS_CUT_DB;
  /** The cut the synthesizer's volumes were last set with. */
  private appliedCutDb = FOCUS_CUT_DB;

  /** Changes how far the focus turns the other tracks down (#83). */
  setFocusCut(db: number) {
    if (db === this.focusCutDb) return;
    this.focusCutDb = db;
    if (this.ready) this.applyMix(null, this.mix);
  }

  setMix(mix: MixerSettings) {
    const previous = this.mix;
    this.mix = mix;
    if (this.ready) this.applyMix(previous, mix);
    // Pan and the interpretation are in the generated MIDI.
    const pansChanged = this.applyPans(mix);
    if (!pansChanged && previous.interpretation === mix.interpretation) return;
    this.regenerateMidi();
  }

  /** Regenerates the MIDI now, or at the next pause during playback. */
  private regenerateMidi() {
    if (this.playing) this.midiPending = true;
    else this.reloadMidi();
  }

  /**
   * Shows the score again after the music changed (edits, undo, track
   * changes): re-renders without the "Rendering…" status and regenerates the
   * MIDI (at the next pause during playback, like pan). `trackIndex` is where
   * the shown track is now, and `mix` the mix in the new track order.
   */
  refresh({
    trackIndex,
    view,
    mix,
    stack,
  }: {
    trackIndex: number;
    view: TrackView;
    mix: MixerSettings;
    stack?: TrackStack;
  }) {
    const track = this.score.tracks[trackIndex];
    if (!track) return;
    this.trackIndex = trackIndex;
    this.applyStack(stack);
    this.mix = mix;
    this.applyPans(mix);
    this.applyView(view);
    this.hasMirror = this.score.tracks.some((t) => mirrorOf(t) !== null);
    this.api.settings.notation.elements.set(NotationElement.GuitarTuning, !this.hasMirror);
    this.api.updateSettings();
    this.quietRender = true;
    this.api.renderTracks(this.shownTracks());
    this.regenerateMidiSoon();
  }

  private midiTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Typing sends an edit per key: the MIDI (and the engine's song) is made
   * once the edits pause, not for every key.
   */
  private regenerateMidiSoon() {
    if (this.midiTimer) clearTimeout(this.midiTimer);
    this.midiTimer = setTimeout(() => {
      this.midiTimer = null;
      if (!this.destroyed) this.regenerateMidi();
    }, MIDI_DEBOUNCE_MS);
  }

  /** Makes any waiting MIDI now (before playing). */
  private flushMidi() {
    if (!this.midiTimer) return;
    clearTimeout(this.midiTimer);
    this.midiTimer = null;
    this.regenerateMidi();
  }

  /**
   * Edit mode: clicks place the edit cursor (and still move the playback
   * cursor), and dragging selects beats to edit instead of a range to play.
   */
  setEditing(editing: boolean) {
    this.editing = editing;
    this.updateInteraction();
    this.api.updateSettings();
  }

  /** Clicks move the playback cursor (and select ranges) outside edit mode, but not when locked. */
  private updateInteraction() {
    this.api.settings.player.enableUserInteraction =
      !this.editing && !(this.seekLocked && this.playing);
  }

  private seekLocked = false;

  /**
   * Practice together: while on, a click in the score cannot move the cursor during playback
   * (it still can while stopped or paused). alphaTab reads the setting when the mouse is used.
   * The audio lanes then follow only jumps of the notes, not small drifts.
   */
  setSeekLock(on: boolean) {
    this.seekLocked = on;
    this.updateInteraction();
    // A session's lanes only follow jumps of the notes, not small drifts (#258).
    this.lanePlayback?.setTolerant(on);
  }

  /** Clears a range selected with the mouse outside edit mode (a loop stays). */
  clearSelection() {
    if (this.loop) return;
    this.settingRange = true;
    try {
      this.api.playbackRange = null;
      this.api.clearPlaybackRangeHighlight();
    } finally {
      this.settingRange = false;
    }
    this.callbacks.onRangeSelect?.(null);
  }

  /** Loops `range` (whole bars), or stops looping with null. */
  setLoop(range: LoopRange | null) {
    this.loop = range;
    this.applyLoop();
  }

  /** Counts a bar in before every loop (native engine only; #83). */
  private loopCountIn = false;
  setLoopCountIn(on: boolean) {
    if (on === this.loopCountIn) return;
    this.loopCountIn = on;
    this.applyLoop();
  }

  /** Clicks in the tempo and time of bar `index` (beat length at normal speed). */
  private countInAt(
    index: number,
    beats: number | null = null,
  ): { beats: number; beatSeconds: number } | null {
    const bar =
      this.score.masterBars[Math.max(0, Math.min(index, this.score.masterBars.length - 1))];
    if (!bar) return null;
    const beatSeconds = (60 / tempoAt(this.score, index)) * (4 / bar.timeSignatureDenominator);
    return { beats: beats ?? bar.timeSignatureNumerator, beatSeconds };
  }

  private applyLoop() {
    const { api } = this;
    const loop = this.loop;
    this.settingRange = true;
    try {
      if (!loop) {
        this.engine?.setLoop(null);
        this.lanePlayback?.setLoop(null);
        // Without a loop to take off, a range the user just dragged stays selected (#53).
        if (!this.appliedRange) return;
        this.appliedRange = null;
        api.isLooping = false;
        api.playbackRange = null;
        api.clearPlaybackRangeHighlight();
        return;
      }
      const cache = api.tickCache;
      const first = this.score.masterBars[loop.start];
      const last = this.score.masterBars[loop.end];
      if (!cache || !first || !last) return; // applied once the MIDI is loaded
      const range = new PlaybackRange();
      range.startTick = cache.getMasterBarStart(first);
      range.endTick = cache.getMasterBarStart(last) + last.calculateDuration();
      this.appliedRange = { startTick: range.startTick, endTick: range.endTick };
      this.engine?.setLoop(this.appliedRange, this.loopCountIn ? this.countInAt(loop.start) : null);
      this.lanePlayback?.setLoop(this.appliedRange);
      api.playbackRange = range;
      api.isLooping = true;
      this.highlightLoop();
      const tick = api.tickPosition;
      if (this.restartPending || tick < range.startTick || tick >= range.endTick) {
        api.tickPosition = range.startTick;
        if (this.resume) this.resume.tick = range.startTick;
      }
    } finally {
      this.settingRange = false;
    }
  }

  private highlightLoop() {
    const loop = this.loop;
    const staff = this.track.staves[0];
    const start = staff?.bars[loop?.start ?? -1]?.voices[0]?.beats[0];
    const end = staff?.bars[loop?.end ?? -1]?.voices[0]?.beats.at(-1);
    if (start && end) this.api.highlightPlaybackRange(start, end);
  }

  /** A range selected with the mouse: reported as whole bars (and snapped to them). */
  private onPlaybackRangeChanged(range: synth.PlaybackRange | null) {
    if (this.settingRange) return;
    const applied = this.appliedRange;
    if (range && applied?.startTick === range.startTick && applied.endTick === range.endTick) {
      return; // our own loop, reported back by the synthesizer
    }
    const cache = this.api.tickCache;
    if (!range || !cache) {
      // A click clears alphaTab's range; a loop stays until it is turned off.
      if (this.loop) this.applyLoop();
      else this.callbacks.onRangeSelect?.(null);
      return;
    }
    const barAt = (tick: number) => {
      const bars = this.score.masterBars;
      let index = 0;
      for (let i = 0; i < bars.length; i++) {
        if (cache.getMasterBarStart(bars[i]!) <= tick) index = i;
      }
      return index;
    };
    // The end tick is where the range stops (exclusive).
    const selected = {
      start: barAt(range.startTick),
      end: barAt(Math.max(range.startTick, range.endTick - 1)),
    };
    if (this.loop) this.setLoop(selected);
    this.callbacks.onRangeSelect?.(selected);
  }

  /** Playback speed in percent (100 = as written). */
  setSpeed(percent: number) {
    this.api.playbackSpeed = percent / 100;
    this.lanePlayback?.setSpeed(percent / 100);
  }

  /** Whether playback is running (or about to: a count-in counts). */
  isPlaying(): boolean {
    return this.playing;
  }

  /** The tick at which a bar starts (0-based), or 0 for a bar that does not exist. */
  barStartTick(index: number): number {
    const bar = this.score.masterBars[index];
    if (!bar) return 0;
    return this.api.tickCache?.getMasterBarStart(bar) ?? bar.start;
  }

  /** The playback position in alphaTab ticks. */
  getTick(): number {
    return this.api.tickPosition;
  }

  /** Moves the playback cursor to a tick, also while playing (Practice together). */
  seekToTick(tick: number) {
    const bars = this.score.masterBars;
    let index = 0;
    for (let i = 0; i < bars.length; i += 1) {
      const start = this.api.tickCache?.getMasterBarStart(bars[i]!) ?? bars[i]!.start;
      if (start <= tick) index = i;
      else break;
    }
    this.delayer.clear();
    this.restartPending = false;
    this.api.tickPosition = tick;
    if (this.resume) this.resume.tick = tick;
    this.reportBar(index);
    this.scrollToBar(index);
  }

  /**
   * Where playback is heard now, in score milliseconds: the last position alphaTab reported
   * (already delayed by the output latency) moved on by the time since, at the playback speed.
   */
  heardTimeMs(): number | null {
    const stamp = this.heard;
    if (!stamp) return null;
    if (!this.playing) return stamp.ms;
    return stamp.ms + (performance.now() - stamp.at) * this.api.playbackSpeed;
  }

  private heard: { ms: number; at: number } | null = null;

  /** How long after a start the sound is heard, in milliseconds (Practice together). */
  outputLatencyMs(): number {
    return this.outputDelayMs();
  }

  /**
   * Whether the song is loaded, so Play starts it (Practice together asks before a start).
   * Not while the MIDI of an edit loads: a start then waits for the load and comes late.
   */
  isReady(): boolean {
    return this.ready && !this.midiBusy;
  }

  /**
   * Practice together: before a shared start, makes the MIDI of a recent edit now and waits until
   * it is loaded. Otherwise `playPause` makes it at the agreed instant, and this computer starts
   * late by the time that takes (the count-in, the metronome and the song all move together).
   * Gives up after `timeoutMs`, so a load that never ends cannot hold a start for ever.
   */
  async prepareStart(timeoutMs = PREPARE_START_TIMEOUT_MS): Promise<boolean> {
    this.flushMidi();
    const until = performance.now() + timeoutMs;
    while (!this.destroyed && this.midiBusy && performance.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, PREPARE_START_POLL_MS));
    }
    // The lanes of the song play from their own engine: it must have the song before the start.
    if (this.lanePlayback && !(await this.lanePlayback.ready())) return false;
    return this.isReady();
  }

  /**
   * Gets the sound ready for a start nobody clicked (Practice together: the other computer's Play
   * starts it here). A browser only opens sound output after a click or a key press, and the
   * output latency is only known once the output was opened, so this is called from the click
   * that hosts or joins a session. Without it a guest's first count-in and metronome clicks are
   * silent or late, and the first start is not moved earlier by the output latency.
   */
  async warmUpAudio(): Promise<void> {
    await primeClickAudio();
    if (this.engine) return;
    // alphaTab's output opens (and resumes) its AudioContext when asked to activate.
    (this.api.player?.output as { activate?: () => void } | undefined)?.activate?.();
    if (!this.latencyMeasured) {
      this.latencyMeasured = true;
      const info = await measureLatency();
      if (!this.destroyed) this.latencyInfo = info;
    }
  }

  /**
   * Metronome: `volume` goes up to 3 (above the master volume). The native engine clicks in
   * the chosen `sound`; alphaTab's synthesizer has one fixed click, and in the native engine
   * it must stay silent so the click is not doubled.
   */
  setMetronome(on: boolean, volume = 1, sound: ClickSoundId = "classic") {
    // alphaTab's synthesizer has one click: the other sounds are played from its metronome
    // events with the Web Audio API.
    const own = on && !this.engine && sound !== "classic";
    this.ownClick = own ? { sound, volume } : null;
    this.api.metronomeVolume = on && !this.engine && !own ? volume : 0;
    this.api.midiEventsPlayedFilter = own ? [midi.MidiEventType.AlphaTabMetronome] : [];
    this.engine?.setClickSound(sound);
    this.engine?.setMetronome(on ? volume : 0);
  }

  /** The metronome sound and volume played from alphaTab's metronome events (synthesizer path). */
  private ownClick: { sound: ClickSoundId; volume: number } | null = null;
  /** The song's tempo map, so a metronome event's tick is a time in the song. */
  private clickTempo: TempoMap | null = null;
  /** Where the song falls on the page's clock while it plays (see `clickHeardAt`). */
  private readonly songTimeline = new SongTimeline();

  /**
   * When the metronome click of a tick is heard, as a `performance.now()` time (#258): the
   * synthesizer renders the tick's song time at the moment the position reports put it at, and it
   * is heard the output latency later (the user's cursor offset is not part of the sound). Each
   * event carries its own tick, so a repeat or a loop that restarted is placed right. alphaTab
   * reports an event only once it was rendered, so it is never heard later than one latency from
   * now. Undefined when it cannot be placed: the click then sounds at once.
   */
  private clickHeardAt(tick: number): number | undefined {
    if (!this.clickTempo) return undefined;
    const rendered = this.songTimeline.pageTimeOf(tickToMs(this.clickTempo, tick));
    if (rendered === null) return undefined;
    const latency = outputLatencyMs(this.latencyInfo, 0);
    return Math.min(rendered + latency, performance.now() + latency);
  }
  private countInSound: ClickSoundId = "classic";

  /** The count-in is on, and for how many beats (null: the bar's time signature). */
  private countInOn = false;
  private countInBeats: number | null = null;
  private countInVolume = 1;
  /** The count-in clicks of the synthesizer path that wait for playback to start. */
  private synthCount: { run: ClickRun | null; timer: ReturnType<typeof setTimeout> } | null = null;

  /**
   * Count-in: `beats` clicks before the song (no value: one bar). alphaTab's own count-in
   * only exists in its synthesizer and only counts one bar, so the synthesizer path clicks
   * its own; the native engine plays and times its own (the song starts right after the last
   * click, and so does the cursor).
   */
  setCountIn(on: boolean, beats?: number, volume = 1, sound: ClickSoundId = "classic") {
    this.countInSound = sound;
    this.countInOn = on;
    this.countInBeats = beats ?? null;
    this.countInVolume = volume;
    this.api.countInVolume = 0;
    if (!this.engine) return;
    this.engine.countIn = on
      ? () => {
          const index = Math.max(0, Math.min(this.lastBar, this.score.masterBars.length - 1));
          return this.countInAt(index, this.countInBeats);
        }
      : null;
  }

  private cancelSynthCount() {
    if (!this.synthCount) return;
    this.once = null; // paused during the count-in: the selection is not played
    clearTimeout(this.synthCount.timer);
    this.synthCount.run?.cancel();
    this.synthCount = null;
    this.playing = false; // the song never started: Play must start it, not pause it
    this.updateInteraction();
    this.callbacks.onPlayingChange?.(false);
  }

  /**
   * Plays one drum sound now (the kit picker): through the native engine, or
   * alphaTab's synthesizer once its sounds are loaded.
   */
  previewDrum(key: number) {
    const sound = playableDrumKey(key);
    if (this.engine) {
      this.engine.preview(PERCUSSION_CHANNEL, sound);
      return;
    }
    if (!this.hasSounds) return;
    const file = new midi.MidiFile();
    file.addEvent(new midi.NoteOnEvent(0, 0, PERCUSSION_CHANNEL, sound, 100));
    file.addEvent(new midi.NoteOffEvent(0, file.division, PERCUSSION_CHANNEL, sound, 0));
    this.api.player?.playOneTimeMidiFile(file);
  }

  /** How long a reference note sounds (ms). */
  static readonly REFERENCE_NOTE_MS = 2500;
  private referenceTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Plays a reference note with an instrument (a GM program), whether or not the song plays:
   * the open strings of the tuner (#83). It rings for `REFERENCE_NOTE_MS`.
   */
  previewNote(pitch: number, program: number, durationMs = ScorePlayer.REFERENCE_NOTE_MS) {
    const channel = REFERENCE_CHANNEL;
    if (this.engine) {
      const engine = this.engine;
      // A new note cuts the previous one off, so fast entry never piles previews up (#90).
      if (this.referenceTimer !== undefined) engine.previewStop(channel);
      engine.preview(channel, pitch, 100, program);
      clearTimeout(this.referenceTimer);
      this.referenceTimer = setTimeout(() => {
        this.referenceTimer = undefined;
        engine.previewStop(channel);
      }, durationMs);
      return;
    }
    if (!this.hasSounds) return;
    const file = new midi.MidiFile();
    // At alphaTab's default 120 BPM a quarter is 0.5 s.
    const ticks = Math.round((file.division * durationMs) / 500);
    file.addEvent(new midi.ProgramChangeEvent(0, 0, channel, program));
    file.addEvent(new midi.NoteOnEvent(0, 0, channel, pitch, 100));
    file.addEvent(new midi.NoteOffEvent(0, ticks, channel, pitch, 0));
    this.api.player?.playOneTimeMidiFile(file);
  }

  /**
   * Shows `trackIndexes` together (a full score, in page layout) at a size for
   * printing. Returns a function that puts back the shown track, layout and zoom.
   */
  showForPrint(trackIndexes: number[], scale: number): () => void {
    const display = this.api.settings.display;
    const before = { scale: display.scale, layout: display.layoutMode };
    const tracks = trackIndexes
      .map((i) => this.score.tracks[i])
      .filter((t): t is NonNullable<typeof t> => t !== undefined);
    display.scale = scale;
    display.layoutMode = LayoutMode.Page;
    // Paper is white: the printed score is always in the light colours.
    applyPalette(this.api.settings, "light");
    this.api.updateSettings();
    this.quietRender = true;
    this.api.renderTracks(tracks.length > 0 ? tracks : [this.track]);
    return () => {
      display.scale = before.scale;
      display.layoutMode = before.layout;
      applyPalette(this.api.settings, this.theme);
      this.api.updateSettings();
      this.quietRender = true;
      this.api.renderTracks(this.shownTracks());
    };
  }

  /** Whether the native engine makes the sound. */
  /** Opens an audio file for the lanes (the native engine plays them, whoever plays the notes). */
  loadSource(location: SourceLocation): Promise<SourceInfo> {
    const lanes = this.engine ?? this.lanePlayback;
    if (!lanes) return Promise.reject(new Error("Audio lanes need the desktop app."));
    return lanes.loadSource(location);
  }

  /** Whether audio lanes are played here: by the native engine, with either way of playing notes. */
  get playsLanes(): boolean {
    return this.engine !== null || this.lanePlayback !== null;
  }

  /** The audio input the monitor track plays (Settings › Audio). */
  private monitorInput: MonitorInputChoice;

  /** The lane being armed or recorded (#249): not saved, the song's own mix is left alone. */
  private liveInput: LiveInput | null = null;

  /**
   * Lends the monitor track to an armed lane (its effects are heard on the live input) and keeps
   * the lane's own clips quiet under a take; null gives the song's own monitor track back.
   */
  setLiveInput(live: LiveInput | null) {
    const before = this.liveInput;
    if (before?.hearLane === live?.hearLane && before?.silentLane === live?.silentLane) return;
    this.liveInput = live;
    if (this.ready) this.applyExtras(heardMix(this.mix));
  }

  /** Plays another input on the monitor track (the choice in Settings changed). */
  setMonitorInput(input: MonitorInputChoice) {
    if (input.device === this.monitorInput.device && input.channel === this.monitorInput.channel) {
      return;
    }
    this.monitorInput = input;
    if (this.ready) this.applyExtras(this.mix);
  }

  get usesNativeEngine(): boolean {
    return this.engine !== null;
  }

  /** Where a beat is drawn: one rectangle per staff (standard notation, tab, drum tab). */
  beatRects(beat: Beat): Rect[] {
    const mirror = mirrorBeatOf(beat);
    const beats = mirror && mirror !== beat ? [beat, mirror] : [beat];
    return beats
      .flatMap((b) => this.api.boundsLookup?.findBeats(b) ?? [])
      .map((bounds) => {
        const bar = bounds.barBounds.visualBounds;
        return { x: bounds.realBounds.x, y: bar.y, w: bounds.realBounds.w, h: bar.h };
      });
  }

  /**
   * Where a note's head (or fret number) is drawn, on each staff, tagged with the kind of the
   * staff: the tab (fret number, drum tab) or the standard notation (notehead).
   */
  noteRects(note: Note): NoteRect[] {
    const mirror = mirrorNoteOf(note);
    return [note, ...(mirror ? [mirror] : [])].flatMap((n) =>
      withStaffKinds(n.beat, this.api.boundsLookup?.findBeats(n.beat) ?? []).flatMap(
        ({ bounds, staff }) =>
          (bounds.notes ?? [])
            .filter((drawn) => drawn.note === n)
            .map(({ noteHeadBounds: b }) => ({ rect: { x: b.x, y: b.y, w: b.w, h: b.h }, staff })),
      ),
    );
  }

  /**
   * Where a string of the tab is drawn at a beat (1 = bottom line, `lines` = top), also when
   * nothing is written on it: the band of that line inside the beat. Falls back to the beat's
   * whole tab staff when the line is out of range. Null when the beat has no tab staff.
   */
  stringLineRect(beat: Beat, line: number, lines: number): Rect | null {
    const tab = withStaffKinds(beat, this.api.boundsLookup?.findBeats(beat) ?? []).find(
      (b) => b.staff === "tab",
    );
    if (!tab) return null;
    const { bounds } = tab;
    const bar = bounds.barBounds.visualBounds;
    const { x, w } = bounds.realBounds;
    if (lines < 2 || line < 1 || line > lines) return { x, y: bar.y, w, h: bar.h };
    const spacing = bar.h / (lines - 1);
    return { x, y: bar.y + (lines - line) * spacing - spacing / 2, w, h: spacing + 1 };
  }

  /**
   * Where a line of the drum tab is drawn at a beat (1 = bottom line), also when nothing is
   * written on it (#178): the bar spans the six lines, from the top line to the bottom one.
   */
  drumLineRect(beat: Beat, line: number): Rect | null {
    const mirror = mirrorBeatOf(beat);
    const bounds = mirror ? this.api.boundsLookup?.findBeats(mirror)?.[0] : undefined;
    if (!bounds) return null;
    const bar = bounds.barBounds.visualBounds;
    const spacing = bar.h / (DRUM_TAB_LINES - 1);
    const { x, w } = bounds.visualBounds;
    return { x, y: bar.y + (DRUM_TAB_LINES - line) * spacing - spacing / 2, w, h: spacing + 1 };
  }

  /** The line of the drum tab drawn at a height of a drum beat (1 = bottom), or null. */
  private drumLineAt(beat: Beat, y: number | null): number | null {
    const mirror = y === null ? null : mirrorBeatOf(beat);
    const bounds = mirror ? this.api.boundsLookup?.findBeats(mirror)?.[0] : undefined;
    return bounds && y !== null ? drumLineAtY(bounds.barBounds.visualBounds, y) : null;
  }

  /**
   * The string line of the guitar tab drawn at a height of a beat (1 = lowest string), or null
   * when the point is not on the tab staff: the notation staff of "Score + tab" has no strings.
   */
  private stringLineAt(beat: Beat, y: number | null): number | null {
    const staff = beat.voice?.bar?.staff;
    const strings = staff && !staff.isPercussion ? staff.stringTuning.tunings.length : 0;
    if (y === null || strings < 2) return null;
    const found = this.api.boundsLookup?.findBeats?.(beat) ?? [];
    const tab = withStaffKinds(beat, found).find((b) => b.staff === "tab");
    return tab ? tabLineAtY(tab.bounds.barBounds.visualBounds, y, strings) : null;
  }

  /**
   * The beat drawn at a point of the score, in the drawing's own pixels (a beat of the drum tab
   * is its drum beat), or null. For the score's right-click menu (#228).
   */
  beatAt(x: number, y: number): Beat | null {
    const beat = this.beatOfStaffAt(x, y) ?? this.api.boundsLookup?.getBeatAtPos(x, y);
    return beat ? realBeatOf(beat) : null;
  }

  /**
   * Remembers where the pointer is, in the drawing's pixels: counted from the top left of the
   * drawing surface, as alphaTab counts. The page layout centres the pages, so the surface is not
   * always at the element's edge.
   */
  private rememberPointer(element: HTMLElement, event: PointerEvent) {
    const rect = (
      element.querySelector<HTMLElement>(".at-surface") ?? element
    ).getBoundingClientRect();
    this.pointerX = event.clientX - rect.left;
    this.pointerY = event.clientY - rect.top;
  }

  /** The beat under the pointer's last press or move, found by height too; null if unknown. */
  private beatUnderPointer(): Beat | null {
    if (this.pointerX === null || this.pointerY === null) return null;
    const beat = this.beatOfStaffAt(this.pointerX, this.pointerY);
    return beat ? realBeatOf(beat) : null;
  }

  /**
   * The beat at a point of the staff that is drawn there. alphaTab finds a beat by x alone among
   * all the staves of a system, so with two tracks stacked in one system a click on one track's
   * staff reports the other track's beat. This picks the staff by height (the nearest one when the
   * point is between the staves) and then the beat by x. Null when the point is in no system.
   */
  private beatOfStaffAt(x: number, y: number): Beat | null {
    const system = this.api.boundsLookup?.staffSystems?.find(
      ({ realBounds: b }) => y >= b.y && y <= b.y + b.h,
    );
    const gapTo = ({ y: top, h }: { y: number; h: number }) => Math.max(top - y, y - (top + h), 0);
    const bars = [...(system?.findBarAtPos(x)?.bars ?? [])].sort(
      (a, b) => gapTo(a.visualBounds) - gapTo(b.visualBounds),
    );
    // One track only (also its score and tab staves, or a drum tab's mirror): alphaTab's own answer
    // is the one the rest of the editor was made for, and the staves of one track place their beats
    // a little differently, which matters for 64th notes. Only different tracks need the height.
    const tracks = new Set(
      bars.flatMap((bar) => {
        const beat = bar.findBeatAtPos(x)?.beat;
        return beat ? [realBeatOf(beat).voice?.bar?.staff?.track ?? beat] : [];
      }),
    );
    if (tracks.size < 2) return null;
    return bars[0]?.findBeatAtPos(x)?.beat ?? null;
  }

  /**
   * The bar drawn at a point of the score, in the drawing's own pixels (from the top left of
   * the surface), or null between the bars. For the score's right-click menu (#83): alphaTab
   * only reports left clicks.
   */
  barAt(x: number, y: number): number | null {
    const lookup = this.api.boundsLookup;
    const beat = lookup?.getBeatAtPos(x, y);
    if (beat) return realBeatOf(beat).voice.bar.index;
    // Beside the notes of a bar: the bar the point is in.
    for (const system of lookup?.staffSystems ?? []) {
      for (const masterBar of system.bars) {
        const b = masterBar.visualBounds;
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return masterBar.index;
      }
    }
    return null;
  }

  /**
   * Every bar of every track as drawn, in the drawing's own pixels (#235): where a transcribed
   * part can be dropped. A track drawn on two staves, or with a drum tab, has a rectangle for each
   * staff. Null while a draw is under way (the bounds would be stale) and before the first draw.
   */
  placementRects(): PlacementRect[] | null {
    const lookup = this.api.boundsLookup;
    if (this.drawing || !lookup) return null;
    const rects: PlacementRect[] = [];
    for (const system of lookup.staffSystems ?? []) {
      for (const masterBar of system.bars) {
        for (const bounds of masterBar.bars) {
          const bar = bounds.bar;
          const track = bar?.staff?.track?.index;
          if (track === undefined || track < 0) continue;
          const { x, y, w, h } = bounds.visualBounds;
          rects.push({ track, bar: bar.index, rect: { x, y, w, h } });
        }
      }
    }
    return rects.length > 0 ? rects : null;
  }

  /** The bar and track nearest to a point of the drawing (#235), or null when none is near. */
  placementAt(x: number, y: number): PlacementSpot | null {
    return nearestPlacement(this.placementRects(), x, y);
  }

  /**
   * Edit mode: the selected beats being played once (#228), or null. Watched on the position
   * events rather than set as alphaTab's playback range: its synthesizer can stall at the end of
   * a range that does not loop, and the native engine knows no such range.
   */
  private once: { startTick: number; endTick: number } | null = null;

  /**
   * Edit mode (#228): plays from `start` to the end of the song, or, with `end`, only to the end
   * of that beat, and then stops back at `start`. A loop keeps playing its own bars. Does nothing
   * while playing or before the sounds are loaded.
   */
  playFrom(start: Beat, end: Beat | null = null) {
    if (!this.ready || this.playing) return;
    this.flushMidi(); // the beats' ticks come from the MIDI: it must hold the last edits
    const cache = this.api.tickCache;
    const startTick = cache?.getBeatStart(start);
    if (cache == null || startTick === undefined) return;
    this.seekToBeat(start); // (forgets an earlier selection: set the new one after it)
    this.once =
      end && !this.loop
        ? {
            startTick,
            endTick: Math.max(startTick + 1, cache.getBeatStart(end) + end.playbackDuration),
          }
        : null;
    this.playPause();
  }

  /** The selection played once has been heard to its end: stop, back at its start. */
  private stopAfterOnce(tick: number) {
    const once = this.once;
    if (!once || !this.playing || tick < once.endTick) return;
    this.once = null;
    this.playPause();
    this.api.tickPosition = once.startTick;
  }

  /** Moves the playback cursor to a beat. */
  seekToBeat(beat: Beat) {
    const tick = this.api.tickCache?.getBeatStart(beat);
    if (tick === undefined) return;
    this.once = null; // the user moved on: a selection played once is forgotten
    this.delayer.clear();
    this.restartPending = false;
    this.api.tickPosition = tick;
    if (this.resume) this.resume.tick = tick;
    this.reportBar(beat.voice.bar.index);
  }

  /**
   * Switches instrument sounds. The current sounds keep playing while the new
   * ones download; then playback pauses briefly while the synthesizer loads
   * them, and continues from the same position. If the user switches again
   * before a download finishes, only the latest choice is loaded.
   */
  async setSoundFont(url: string): Promise<void> {
    const request = ++this.soundFontRequest;
    const isCurrent = () => request === this.soundFontRequest && !this.destroyed;
    // A SoundFont the user added is read by the native engine itself, from the app data folder;
    // alphaTab's synthesizer gets its bytes.
    const stored = isStoredSoundFontId(url);
    let bytes: Uint8Array | null = null;
    try {
      if (!stored) bytes = await downloadSoundFont(url);
      else if (!this.engine) bytes = await readStoredSoundFont(storedKey(url));
      await this.synthReady;
    } catch (error) {
      if (isCurrent()) {
        this.callbacks.onSoundFontError?.(asError(error), { previousKept: this.hasSounds });
      }
      return;
    }
    if (!isCurrent()) return;

    if (this.engine) {
      await this.useEngineSoundFont(url, bytes, isCurrent);
      return;
    }
    if (!bytes) return;

    const { api } = this;
    // While a previous switch is still loading, keep the position from before it.
    if (this.ready) this.resume = { tick: api.tickPosition, play: this.playing };
    this.playing = false;
    api.pause();
    this.setReady(false);
    this.hasSounds = false;
    api.resetSoundFonts();
    api.loadSoundFont(bytes, false);
  }

  /** Native engine: hands the sounds to the engine, then playback is ready. */
  private async useEngineSoundFont(
    url: string,
    bytes: Uint8Array | null,
    isCurrent: () => boolean,
  ) {
    const engine = this.engine!;
    const wasPlaying = this.playing;
    if (wasPlaying) this.api.pause();
    this.setReady(false);
    try {
      if (bytes) await engine.useSoundFont(url.split("/").pop() ?? url, bytes);
      else await engine.useStoredSoundFont(storedKey(url));
    } catch (error) {
      if (isCurrent()) {
        this.callbacks.onSoundFontError?.(asError(error), { previousKept: this.hasSounds });
        // A failed load leaves the engine with the sounds it had, so playback is usable again:
        // without this, Play and the sound picker would stay disabled after the pause above.
        if (this.hasSounds && this.alphaTabReady) {
          this.setReady(true);
          if (wasPlaying) {
            this.playing = true;
            this.api.play();
          }
        }
      }
      return;
    }
    if (!isCurrent()) return;
    this.hasSounds = true;
    if (this.alphaTabReady) {
      this.applyMix(null, this.mix);
      this.applyLoop();
      this.setReady(true);
      if (wasPlaying) {
        this.playing = true;
        this.api.play();
      }
    }
  }

  playPause() {
    if (!this.ready) return;
    if (this.synthCount) {
      // Paused while the count-in clicks.
      this.cancelSynthCount();
      this.playing = false;
      return;
    }
    this.flushMidi();
    this.restartPending = false;
    if (!this.playing && !this.engine && this.countInOn) {
      const clicks = this.countInAt(
        Math.max(0, Math.min(this.lastBar, this.score.masterBars.length - 1)),
        this.countInBeats,
      );
      if (clicks) {
        const beatSeconds = clicks.beatSeconds / this.api.playbackSpeed;
        this.playing = true;
        this.updateInteraction();
        this.synthCount = {
          run: playCountInClicks(clicks.beats, beatSeconds, this.countInVolume, this.countInSound),
          timer: setTimeout(
            () => {
              this.synthCount = null;
              this.api.playPause();
            },
            clicks.beats * beatSeconds * 1000,
          ),
        };
        // The button shows Pause while the clicks sound, and a second Play cannot cancel them.
        this.callbacks.onPlayingChange?.(true);
        return;
      }
    }
    this.playing = !this.playing;
    this.updateInteraction();
    this.api.playPause();
  }

  /** Pauses playback (a song whose tab is hidden must not keep playing). */
  pause() {
    if (this.ready && this.playing) this.playPause();
  }

  /** Zooms the notation (1 = 100%). */
  private theme: ScoreTheme = "light";

  /** Draws the score in light or dark colours (#83). */
  setTheme(theme: ScoreTheme) {
    if (theme === this.theme) return;
    this.theme = theme;
    applyPalette(this.api.settings, theme);
    this.api.updateSettings();
    this.quietRender = true;
    this.api.render();
  }

  setZoom(scale: number) {
    this.api.settings.display.scale = scale;
    this.api.updateSettings();
    this.api.render();
  }

  /** Practice: Stop inside a loop makes the next Play start at the loop start (#93). */
  private restartOnStop = false;
  /** Stopped at the loop start: a changed loop moves the restart point with it. */
  private restartPending = false;
  setRestartOnStop(on: boolean) {
    this.restartOnStop = on;
    if (!on) this.restartPending = false;
  }

  /** Stops playback; true when the next Play will start at the loop start. */
  stop(): boolean {
    const restart = this.restartOnStop && this.loop !== null && this.appliedRange !== null;
    if (this.resume)
      this.resume = { tick: restart ? this.appliedRange!.startTick : 0, play: false };
    this.playing = false;
    this.delayer.clear();
    this.cancelSynthCount();
    this.api.stop();
    if (restart) {
      this.api.tickPosition = this.appliedRange!.startTick;
      this.reportBar(this.loop!.start);
    } else {
      // Stop shows the start of the score again (the cursor of the track panel too); Pause
      // stays where it is.
      this.scrollToBar(0);
      this.reportBar(0);
    }
    this.restartPending = restart;
    this.callbacks.onActiveBeatsChange?.([]);
    return restart;
  }

  /**
   * Moves the playback cursor into a bar: `position` is a fractional bar (2.5 is halfway through
   * the third bar), as the audio lanes place their position line.
   */
  seekToBarPosition(position: number) {
    const bars = this.score.masterBars;
    if (bars.length === 0 || !Number.isFinite(position)) return;
    const index = Math.min(bars.length - 1, Math.max(0, Math.floor(position)));
    const masterBar = bars[index]!;
    const start = this.api.tickCache?.getMasterBarStart(masterBar) ?? masterBar.start;
    const into = Math.min(1, Math.max(0, position - index));
    this.seekToTick(Math.round(start + into * masterBar.calculateDuration()));
  }

  private readonly layoutListeners = new Set<() => void>();

  /**
   * Calls `listener` after every draw of the notation (an edit, a zoom, a new layout or window
   * size), when the bars may have moved. Returns the function that stops it.
   */
  onLayoutChange(listener: () => void): () => void {
    this.layoutListeners.add(listener);
    return () => {
      this.layoutListeners.delete(listener);
    };
  }

  /**
   * Where each bar is drawn in the continuous layout: its left edge and width in pixels from the
   * left of the notation (the same x as the scrolled surface). Null in the page layout (bars wrap
   * onto lines), before the first draw, and while a draw has not placed every bar.
   */
  barBounds(): BarSpan[] | null {
    const lookup = this.api.boundsLookup;
    if (this.layout !== "horizontal" || !lookup) return null;
    const spans: BarSpan[] = [];
    for (let i = 0; i < this.score.masterBars.length; i++) {
      const bounds = lookup.findMasterBarByIndex(i)?.visualBounds;
      if (!bounds) return null;
      spans.push({ x: bounds.x, width: bounds.w });
    }
    return spans.length > 0 ? spans : null;
  }

  /** The box the notation scrolls in (sideways in the continuous layout). */
  scrollContainer(): HTMLElement {
    return this.scroller;
  }

  /** Moves the playback cursor to the start of a bar (0-based). */
  seekToBar(barIndex: number) {
    const masterBar = this.score.masterBars[barIndex];
    if (!masterBar) return;
    const tick = this.api.tickCache?.getMasterBarStart(masterBar) ?? masterBar.start;
    this.delayer.clear();
    this.restartPending = false;
    this.api.tickPosition = tick;
    if (this.resume) this.resume.tick = tick; // seeking while new sounds load
    this.reportBar(barIndex);
    this.scrollToBar(barIndex);
  }

  /**
   * Brings the start of a bar into view at once, also while playing (alphaTab only follows
   * the cursor as it moves, and a seek by bar must show the bar it went to): the continuous
   * layout scrolls sideways to the bar, the page layout down to its line.
   */
  private scrollToBar(barIndex: number) {
    const bounds = this.api.boundsLookup?.findMasterBarByIndex(barIndex)?.visualBounds;
    if (!bounds) return;
    const scroller = this.scroller.getBoundingClientRect();
    const surface = this.surface.getBoundingClientRect();
    const margin = 16;
    if (this.layout === "horizontal") {
      const x = surface.left - scroller.left + this.scroller.scrollLeft + bounds.x;
      this.scroller.scrollTo({ left: Math.max(0, x - margin), behavior: "instant" });
    } else {
      const y = surface.top - scroller.top + this.scroller.scrollTop + bounds.y;
      this.scroller.scrollTo({ top: Math.max(0, y - margin), behavior: "instant" });
    }
  }

  /**
   * Renders the whole song with the current mix (volumes, mute and solo, pan,
   * master) to sound, without playing it: for the WAV export. `onProgress`
   * gets the fraction done (0…1). Needs the instrument sounds to be loaded.
   */
  async renderAudio(onProgress?: (fraction: number) => void): Promise<RenderedAudio> {
    if (!this.ready)
      throw new Error("The instrument sounds are still loading. Try again in a moment.");
    this.pause();
    if (this.engine) {
      // Rendered by the engine, with the effect chains, once the latest mix has reached it.
      onProgress?.(0);
      await this.engine.settled();
      const samples = await renderEngineAudio(EXPORT_SAMPLE_RATE);
      onProgress?.(1);
      return { samples, sampleRate: EXPORT_SAMPLE_RATE, channels: 2 };
    }
    // Exported as it is heard: a practice mode (backing only…) is part of it.
    const heard = heardMix(this.mix);
    const trackVolume = new Map<number, number>();
    this.score.tracks.forEach((_, index) => {
      const mix = heard.tracks[index];
      trackVolume.set(index, mix && isAudible(heard, index) ? mix.volume : 0);
    });
    const options = {
      sampleRate: EXPORT_SAMPLE_RATE,
      useSyncPoints: false,
      masterVolume: this.mix.master,
      metronomeVolume: 0,
      trackVolume,
      trackTranspositionPitches: new Map<number, number>(),
    } as Parameters<AlphaTabApi["exportAudio"]>[0];
    const exporter = await this.api.exportAudio(options);
    const chunks: Float32Array[] = [];
    try {
      for (;;) {
        const chunk = await exporter.render(EXPORT_CHUNK_MS);
        if (!chunk) break;
        chunks.push(chunk.samples);
        if (chunk.endTime > 0) onProgress?.(Math.min(1, chunk.currentTime / chunk.endTime));
      }
    } finally {
      exporter.destroy();
    }
    onProgress?.(1);
    // alphaTab's synthesizer is stereo: interleaved left and right samples.
    return { samples: concatSamples(chunks), sampleRate: EXPORT_SAMPLE_RATE, channels: 2 };
  }

  destroy() {
    this.destroyed = true;
    if (this.midiTimer) clearTimeout(this.midiTimer);
    this.engine?.destroy();
    this.lanePlayback?.destroy();
    this.delayer.clear();
    this.api.destroy();
  }
}
