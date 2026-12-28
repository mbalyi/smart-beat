import { LayoutMode, midi, PlayerOutputMode, synth, TabRhythmMode } from "@coderline/alphatab";

import { mixerReducer, mixFromScore } from "@/lib/score/mixer";
import { mirrorOf } from "@/lib/score/drum-tab";
import { cloneNote, type Track } from "@/lib/score/model";
import {
  isSoundFont,
  ScorePlayer,
  type ScorePlayerCallbacks,
  type ScorePlayerOptions,
} from "@/lib/score/player";
import { parseScore, type TrackView } from "@/lib/score/score";
import { playClick, playCountInClicks } from "@/lib/audio/count-in-clicks";
import { readStoredSoundFont } from "@/lib/tauri";
import { FakeAlphaTabApi } from "@/test/fake-alphatab";
import { generateMidi, noteOns } from "@/test/playback";
import { fixtureBytes } from "@/test/score";

const { PlayerState } = synth;

vi.mock(import("@coderline/alphatab"), async (importOriginal) => ({
  ...(await importOriginal()),
  AlphaTabApi: (await import("@/test/fake-alphatab")).FakeAlphaTabApi as never,
}));

vi.mock(import("@/lib/audio/count-in-clicks"), async (importOriginal) => ({
  ...(await importOriginal()),
  playCountInClicks: vi.fn(() => ({ cancel: vi.fn() })),
  playClick: vi.fn(),
  primeClickAudio: vi.fn(async () => {}),
}));

vi.mock(import("@/lib/tauri"), async (importOriginal) => ({
  ...(await importOriginal()),
  readStoredSoundFont: vi.fn(async () => soundFont(7)),
}));

type Callback<K extends keyof ScorePlayerCallbacks> = NonNullable<ScorePlayerCallbacks[K]>;

const SONIVOX = "/soundfont/sonivox.sf3";
const FLUID = "/soundfont/FluidR3Mono_GM.sf3";
/** A minimal SoundFont header: RIFF, size, `sfbk`, then a marker byte. */
const soundFont = (marker: number) =>
  new Uint8Array([
    ...new TextEncoder().encode("RIFF"),
    0,
    0,
    0,
    0,
    ...new TextEncoder().encode("sfbk"),
    marker,
  ]);

/** Distinct bytes per SoundFont, so tests can tell which one was loaded. */
const BYTES: Record<string, Uint8Array> = {
  [SONIVOX]: soundFont(1),
  [FLUID]: soundFont(2),
};

/** `fetch` whose downloads finish when the test says so. */
function stubDownloads() {
  const pending = new Map<string, { resolve: (r: Response) => void; reject: (e: Error) => void }>();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string) =>
        new Promise<Response>((resolve, reject) => pending.set(url, { resolve, reject })),
    ),
  );
  const settle = async (
    url: string,
    how: (p: NonNullable<ReturnType<typeof pending.get>>) => void,
  ) => {
    const download = pending.get(url);
    if (!download) throw new Error(`${url} was not requested`);
    pending.delete(url);
    how(download);
    await flush();
  };
  return {
    finish: (url: string) => settle(url, (d) => d.resolve(new Response(BYTES[url]!.slice()))),
    fail: (url: string, status = 404) =>
      settle(url, (d) => d.resolve(new Response(null, { status }))),
    /** A server that answers with a web page (e.g. a dev server's fallback). */
    html: (url: string) =>
      settle(url, (d) => d.resolve(new Response("<!DOCTYPE html><html></html>"))),
    error: (url: string) => settle(url, (d) => d.reject(new TypeError("offline"))),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setup(overrides: Partial<ScorePlayerOptions> = {}) {
  const downloads = stubDownloads();
  const { score, summary } = parseScore(fixtureBytes("practice-song.gp"));
  const callbacks = {
    onRenderingChange: vi.fn<Callback<"onRenderingChange">>(),
    onReadyChange: vi.fn<Callback<"onReadyChange">>(),
    onPlayingChange: vi.fn<Callback<"onPlayingChange">>(),
    onPositionChange: vi.fn<Callback<"onPositionChange">>(),
    onBarChange: vi.fn<Callback<"onBarChange">>(),
    onBarPosition: vi.fn<Callback<"onBarPosition">>(),
    onSoundFontError: vi.fn<Callback<"onSoundFontError">>(),
    onError: vi.fn<Callback<"onError">>(),
    onActiveBeatsChange: vi.fn<Callback<"onActiveBeatsChange">>(),
    onBeatClick: vi.fn<Callback<"onBeatClick">>(),
    onBeatDrag: vi.fn<Callback<"onBeatDrag">>(),
    onRendered: vi.fn<Callback<"onRendered">>(),
    onRangeSelect: vi.fn<Callback<"onRangeSelect">>(),
    onLoopRestart: vi.fn<Callback<"onLoopRestart">>(),
    onSeekBlocked: vi.fn<Callback<"onSeekBlocked">>(),
  } satisfies ScorePlayerCallbacks;
  const mix = mixFromScore(summary);
  const player = new ScorePlayer(
    {
      element: document.createElement("div"),
      scrollElement: document.createElement("div"),
      score,
      trackIndex: 0,
      view: { notation: "score-tab", rhythm: false },
      layout: "page",
      mix,
      soundFontUrl: SONIVOX,
      ...overrides,
    },
    callbacks,
  );
  const api = FakeAlphaTabApi.last;
  /** alphaTab finished loading the SoundFont and the song. */
  const becomeReady = () => api.player.readyForPlayback.trigger();
  const setPlaying = (playing: boolean) => {
    api.playerState = playing ? PlayerState.Playing : PlayerState.Paused;
    api.playerStateChanged.trigger({ state: api.playerState, stopped: false });
  };
  const element = api.element;
  return { player, api, score, mix, callbacks, downloads, becomeReady, setPlaying, element };
}

/** A player whose default sounds are loaded and which can play. */
async function readySetup(overrides: Partial<ScorePlayerOptions> = {}) {
  const context = await setup(overrides);
  context.api.player.ready.trigger();
  await context.downloads.finish(SONIVOX);
  context.becomeReady();
  vi.clearAllMocks();
  return context;
}

describe("isSoundFont", () => {
  it("recognises SF2/SF3 files by their RIFF header", () => {
    expect(isSoundFont(soundFont(0))).toBe(true);
    expect(isSoundFont(new TextEncoder().encode("<!DOCTYPE html><html>"))).toBe(false);
    expect(isSoundFont(new TextEncoder().encode("RIFF0000WAVEfmt "))).toBe(false); // audio, not sounds
    expect(isSoundFont(new Uint8Array([82, 73]))).toBe(false);
  });
});

describe("ScorePlayer", () => {
  it("configures alphaTab for glitch-free rendering and playback", async () => {
    const { api, score } = await setup({ layout: "horizontal", reducedMotion: true });
    const { settings } = api;

    expect(settings.display.layoutMode).toBe(LayoutMode.Horizontal);
    expect(settings.player.outputMode).toBe(PlayerOutputMode.WebAudioAudioWorklets);
    expect(settings.player.bufferTimeInMilliseconds).toBe(500);
    expect(settings.player.soundFont).toBeNull(); // loaded by the adapter
    expect(settings.core.fontDirectory).toBe("/font/");
    expect(settings.player.enableCursor).toBe(true);
    expect(settings.player.enableUserInteraction).toBe(true);
    expect(settings.player.enableAnimatedBeatCursor).toBe(false);
    expect(api.renderScore).toHaveBeenCalledWith(score, [0]);
  });

  it("loads the SoundFont once the synthesizer is ready", async () => {
    const { api, downloads } = await setup();

    await downloads.finish(SONIVOX);
    expect(api.loadSoundFont).not.toHaveBeenCalled();

    api.player.ready.trigger();
    await flush();
    expect(api.loadSoundFont).toHaveBeenCalledExactlyOnceWith(BYTES[SONIVOX], false);
  });

  it("writes pan into the model before the MIDI is generated", async () => {
    const { score } = await setup();
    expect(score.tracks[1]!.playbackInfo.balance).toBe(4); // pan -0.5
  });

  it("reports rendering, playing, tempo and bar changes", async () => {
    const { api, callbacks, setPlaying } = await setup();

    api.renderStarted.trigger(false);
    api.renderFinished.trigger({});
    setPlaying(true);
    api.playerPositionChanged.trigger({
      currentTime: 0,
      endTime: 12_000,
      originalTempo: 60,
      modifiedTempo: 0,
    });
    api.playedBeatChanged.trigger({ voice: { bar: { index: 2 } } });

    expect(callbacks.onRenderingChange.mock.calls).toEqual([[true], [false]]);
    expect(callbacks.onPlayingChange).toHaveBeenCalledWith(true);
    expect(callbacks.onPositionChange).toHaveBeenCalledWith({
      currentMs: 0,
      endMs: 12_000,
      bpm: 60,
    });
    expect(callbacks.onBarChange).toHaveBeenCalledWith(2);
  });

  it("reports the bar position on every position event, for the playhead", async () => {
    const { api, callbacks } = await readySetup();
    const position = (currentTick: number) =>
      api.playerPositionChanged.trigger({
        currentTime: 100,
        endTime: 12_000,
        currentTick,
        originalTempo: 60,
        modifiedTempo: 60,
      });
    position(0);
    position(1920); // half of the first 4/4 bar
    expect(callbacks.onBarPosition.mock.calls.map(([bar]) => bar)).toEqual([0, 0.5]);
  });

  it("reports the position at most once per second, and every tempo change", async () => {
    const { api, callbacks } = await setup();
    const position = (currentTime: number, modifiedTempo = 60) =>
      api.playerPositionChanged.trigger({
        currentTime,
        endTime: 12_000,
        originalTempo: 60,
        modifiedTempo,
      });

    position(100);
    position(400);
    position(1_100);
    position(1_200, 120);

    expect(callbacks.onPositionChange.mock.calls.map(([p]) => [p.currentMs, p.bpm])).toEqual([
      [100, 60],
      [1_100, 60],
      [1_200, 120],
    ]);
  });

  it("reports the bar clicked in the score, even while paused", async () => {
    const { api, score, callbacks } = await setup();

    api.beatMouseDown.trigger(score.tracks[0]!.staves[0]!.bars[3]!.voices[0]!.beats[0]);

    expect(callbacks.onBarChange).toHaveBeenCalledWith(3);
  });

  it("ignores repeated beats in the same bar", async () => {
    const { api, callbacks } = await setup();
    api.playedBeatChanged.trigger({ voice: { bar: { index: 1 } } });
    api.playedBeatChanged.trigger({ voice: { bar: { index: 1 } } });
    expect(callbacks.onBarChange).toHaveBeenCalledTimes(1);
  });

  it("applies the whole mix whenever playback becomes ready", async () => {
    const { api, score, mix, callbacks, becomeReady } = await setup();

    becomeReady();

    expect(callbacks.onReadyChange).toHaveBeenCalledWith(true);
    expect(api.masterVolume).toBe(1);
    expect(api.changeTrackVolume).toHaveBeenCalledWith([score.tracks[1]], mix.tracks[1]!.volume);
    expect(api.changeTrackMute).toHaveBeenCalledWith([score.tracks[3]], true);
    expect(api.changeTrackSolo).toHaveBeenCalledTimes(4);
  });

  it("only sends mixer changes that differ", async () => {
    const { player, api, score, mix } = await readySetup();

    player.setMix({
      ...mix,
      master: 0.5,
      tracks: mix.tracks.map((t, i) => (i === 2 ? { ...t, volume: 0.2, solo: true } : t)),
    });

    expect(api.masterVolume).toBe(0.5);
    expect(api.changeTrackVolume).toHaveBeenCalledExactlyOnceWith([score.tracks[2]], 0.2);
    expect(api.changeTrackSolo).toHaveBeenCalledExactlyOnceWith([score.tracks[2]], true);
    expect(api.changeTrackMute).not.toHaveBeenCalled();
    expect(api.loadMidiForScore).not.toHaveBeenCalled();
  });

  it("regenerates the MIDI when a track's interpretation changes (it is in the MIDI)", async () => {
    const { player, api, mix } = await readySetup();
    player.setMix(
      mixerReducer(mix, {
        type: "interpretation",
        track: 0,
        value: { style: "fingers", palmMute: 0.5, accent: 0.5, letRing: false, brush: false },
      }),
    );
    expect(api.loadMidiForScore).toHaveBeenCalledOnce();
  });

  it("applies volume, mute and solo instantly during playback, without reloading", async () => {
    const { player, api, mix, setPlaying } = await readySetup();
    setPlaying(true);

    player.setMix({ ...mix, tracks: mix.tracks.map((t) => ({ ...t, mute: true, volume: 0.5 })) });

    expect(api.changeTrackMute).toHaveBeenCalledTimes(3); // the piano was already muted
    expect(api.changeTrackVolume).toHaveBeenCalledTimes(4);
    expect(api.loadMidiForScore).not.toHaveBeenCalled();
    expect(api.pause).not.toHaveBeenCalled();
  });

  it("keeps mixer changes made before playback is ready for later", async () => {
    const { player, api, score, mix, becomeReady } = await setup();

    player.setMix({ ...mix, tracks: mix.tracks.map((t) => ({ ...t, mute: true })) });
    expect(api.changeTrackMute).not.toHaveBeenCalled();

    becomeReady();
    expect(api.changeTrackMute).toHaveBeenCalledWith([score.tracks[0]], true);
  });

  it("applies pan right away while paused", async () => {
    const { player, api, score, mix } = await readySetup();
    api.tickPosition = 1920;
    api.loadMidiForScore.mockImplementation(() => {
      api.tickPosition = 0; // alphaTab rewinds when a MIDI file is loaded
    });

    player.setMix({ ...mix, tracks: mix.tracks.map((t, i) => (i === 0 ? { ...t, pan: 1 } : t)) });

    expect(score.tracks[0]!.playbackInfo.balance).toBe(16);
    expect(api.loadMidiForScore).toHaveBeenCalledOnce();
    expect(api.tickPosition).toBe(1920);
    expect(api.play).not.toHaveBeenCalled();
  });

  it("survives a MIDI that finishes loading at once (#39 regression)", async () => {
    const { player, api, mix, becomeReady } = await readySetup();
    api.tickPosition = 1920;
    // The new MIDI is ready during the call, which ends the pending resume.
    api.loadMidiForScore.mockImplementation(() => {
      api.tickPosition = 0;
      becomeReady();
    });
    expect(() =>
      player.setMix({ ...mix, tracks: mix.tracks.map((t, i) => (i === 0 ? { ...t, pan: 1 } : t)) }),
    ).not.toThrow();
    expect(api.tickPosition).toBe(1920);
  });

  it("hides alphaTab's rewind while the MIDI is regenerated", async () => {
    const { player, api, mix, callbacks, becomeReady } = await readySetup();
    const position = (currentTime: number) =>
      api.playerPositionChanged.trigger({
        currentTime,
        endTime: 12_000,
        originalTempo: 60,
        modifiedTempo: 60,
      });
    position(5_000);
    api.tickPosition = 4_800;
    api.loadMidiForScore.mockImplementation(() => {
      api.tickPosition = 0;
    });

    player.setMix({ ...mix, tracks: mix.tracks.map((t) => ({ ...t, pan: 1 })) });
    position(0); // reported while the new MIDI loads
    api.tickPosition = 0; // a late rewind from alphaTab
    becomeReady();
    position(5_000);

    expect(api.tickPosition).toBe(4_800);
    expect(api.play).not.toHaveBeenCalled();
    expect(callbacks.onPositionChange.mock.calls.map(([p]) => p.currentMs)).toEqual([5_000]);
  });

  it("never interrupts playback for pan: applies it at the next pause", async () => {
    const { player, api, mix, setPlaying } = await readySetup();
    setPlaying(true);
    api.tickPosition = 5760;

    player.setMix({ ...mix, tracks: mix.tracks.map((t, i) => (i === 1 ? { ...t, pan: 1 } : t)) });
    player.setMix({ ...mix, tracks: mix.tracks.map((t, i) => (i === 1 ? { ...t, pan: 0.5 } : t)) });
    expect(api.loadMidiForScore).not.toHaveBeenCalled();

    setPlaying(false);
    expect(api.loadMidiForScore).toHaveBeenCalledOnce();
    expect(api.tickPosition).toBe(5760);
    expect(api.play).not.toHaveBeenCalled();

    setPlaying(true);
    setPlaying(false);
    expect(api.loadMidiForScore).toHaveBeenCalledOnce(); // nothing left to apply
  });

  it("switches tracks with that track's notation", async () => {
    const { player, api, score } = await setup();

    player.showTrack(1, { notation: "tab", rhythm: true });

    expect(api.renderTracks).toHaveBeenCalledWith([score.tracks[1]]);
    expect(score.tracks[1]!.staves[0]!.showStandardNotation).toBe(false);
    expect(api.settings.notation.rhythmMode).toBe(TabRhythmMode.ShowWithBars);
    expect(api.render).not.toHaveBeenCalled(); // renderTracks renders

    player.showTrack(42, { notation: "tab", rhythm: true });
    expect(api.renderTracks).toHaveBeenCalledOnce();
  });

  describe("Stop scrolls back to the start (#182)", () => {
    const scrollerOf = () => {
      const scroller = document.createElement("div");
      scroller.scrollTo = vi.fn() as never;
      return scroller;
    };
    const barAt = (api: FakeAlphaTabApi, x: number, y: number) => {
      api.boundsLookup = {
        findMasterBarByIndex: (index: number) => ({
          visualBounds: { x: index === 0 ? x : 9999, y, w: 200, h: 100 },
        }),
      } as never;
    };

    it("scrolls the row and the page back to the first bar on Stop", async () => {
      const row = scrollerOf();
      const horizontal = await readySetup({ layout: "horizontal", scrollElement: row });
      barAt(horizontal.api, 16, 0);
      horizontal.player.stop();
      expect(row.scrollTo).toHaveBeenCalledWith({ left: 0, behavior: "instant" });

      const page = scrollerOf();
      const paged = await readySetup({ scrollElement: page });
      barAt(paged.api, 0, 24);
      paged.player.stop();
      expect(page.scrollTo).toHaveBeenCalledWith({ top: 8, behavior: "instant" });
    });

    it("reports the first bar on Stop, so the track panel's cursor goes back too", async () => {
      const { player, callbacks, api } = await readySetup();
      player.seekToBar(3);
      callbacks.onBarChange.mockClear();
      api.tickPosition = 5000;
      player.stop();
      expect(callbacks.onBarChange).toHaveBeenCalledWith(0);
    });

    it("reports the loop start bar when Stop restarts the loop", async () => {
      const { player, callbacks } = await readySetup();
      player.setRestartOnStop(true);
      player.setLoop({ start: 1, end: 2 });
      player.seekToBar(2);
      callbacks.onBarChange.mockClear();
      player.stop();
      expect(callbacks.onBarChange).toHaveBeenCalledWith(1);
    });

    it("does not scroll on Pause", async () => {
      const scroller = scrollerOf();
      const { player, api } = await readySetup({ scrollElement: scroller });
      barAt(api, 0, 24);
      player.playPause();
      player.playPause();
      expect(scroller.scrollTo).not.toHaveBeenCalled();
    });

    it("stays at the loop start when Stop restarts the loop", async () => {
      const scroller = scrollerOf();
      const { player, api } = await readySetup({ scrollElement: scroller });
      barAt(api, 0, 24);
      player.setRestartOnStop(true);
      player.setLoop({ start: 1, end: 2 });
      player.stop();
      expect(scroller.scrollTo).not.toHaveBeenCalled();
    });
  });

  describe("showing the bar that was picked", () => {
    const scrollerOf = () => {
      const scroller = document.createElement("div");
      scroller.scrollTo = vi.fn() as never;
      return scroller;
    };
    const barAt = (api: FakeAlphaTabApi, x: number, y: number) => {
      api.boundsLookup = {
        findMasterBarByIndex: () => ({ visualBounds: { x, y, w: 200, h: 100 } }),
      } as never;
    };

    it("scrolls the continuous row to the start of the bar, also while playing", async () => {
      const scroller = scrollerOf();
      const { player, api, setPlaying } = await readySetup({
        layout: "horizontal",
        scrollElement: scroller,
      });
      barAt(api, 2400, 0);
      setPlaying(true);

      player.seekToBar(3);

      expect(scroller.scrollTo).toHaveBeenCalledWith({ left: 2384, behavior: "instant" });
    });

    it("scrolls the page layout down to the line of the bar", async () => {
      const scroller = scrollerOf();
      const { player, api } = await readySetup({ scrollElement: scroller });
      barAt(api, 40, 1800);

      player.seekToBar(3);

      expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 1784, behavior: "instant" });
    });

    it("does nothing before the score is drawn", async () => {
      const scroller = scrollerOf();
      const { player } = await readySetup({ scrollElement: scroller });

      player.seekToBar(1);

      expect(scroller.scrollTo).not.toHaveBeenCalled();
    });
  });

  describe("stacked tracks in the continuous layout (#157)", () => {
    const tab = { notation: "tab", rhythm: false } as const;
    const score = { notation: "score", rhythm: false } as const;

    it("draws the stacked tracks in their order, each with its notation", async () => {
      const { player, api, score: song } = await setup({ layout: "horizontal" });

      player.setStack({ indexes: [2, 0, 1], views: [score, tab, tab] });

      expect(api.renderTracks).toHaveBeenLastCalledWith([
        song.tracks[2],
        song.tracks[0],
        song.tracks[1],
      ]);
      expect(song.tracks[1]!.staves[0]!.showStandardNotation).toBe(false);
    });

    it("keeps editing the shown track while others are stacked", async () => {
      const { player, api, score: song } = await setup({ layout: "horizontal" });

      player.showTrack(1, tab, { indexes: [0, 1], views: [tab, tab] });

      expect(api.renderTracks).toHaveBeenLastCalledWith([song.tracks[0], song.tracks[1]]);
      player.setView(score);
      expect(song.tracks[1]!.staves[0]!.showTablature).toBe(false);
      expect(song.tracks[0]!.staves[0]!.showTablature).toBe(true);
    });

    it("draws only the shown track in the page layout and all of them when continuous", async () => {
      const { player, api, score: song } = await setup();
      player.setStack({ indexes: [0, 2], views: [tab, tab] });
      expect(api.renderTracks).not.toHaveBeenCalled(); // page layout: nothing changes

      player.setLayout("horizontal");
      expect(api.renderTracks).toHaveBeenLastCalledWith([song.tracks[0], song.tracks[2]]);

      player.setLayout("page");
      expect(api.settings.display.layoutMode).toBe(LayoutMode.Page);
      expect(api.renderTracks).toHaveBeenLastCalledWith([song.tracks[0]]);
    });

    it("refreshes after an edit with the whole stack", async () => {
      const { player, api, score: song, mix } = await setup({ layout: "horizontal" });

      player.refresh({
        trackIndex: 0,
        view: tab,
        mix,
        stack: { indexes: [0, 1], views: [tab, tab] },
      });

      expect(api.renderTracks).toHaveBeenLastCalledWith([song.tracks[0], song.tracks[1]]);
    });

    describe("the drum tab of a stacked drum track", () => {
      const both = { notation: "score-tab", rhythm: false } as const;
      const stackOf = (views: TrackView[]) => ({ indexes: [0, 2], views });
      const drumsOf = (song: { tracks: unknown[] }) => song.tracks[2] as never as Track;

      it("is there when the stack is restored with the guitar active", async () => {
        const { score: song } = await setup({ layout: "horizontal", stack: stackOf([both, both]) });

        expect(mirrorOf(drumsOf(song))).not.toBeNull();
      });

      it("survives an edit of the active guitar and a change of its notation", async () => {
        const {
          player,
          score: song,
          mix,
        } = await setup({
          layout: "horizontal",
          stack: stackOf([both, both]),
        });

        player.refresh({ trackIndex: 0, view: both, mix, stack: stackOf([both, both]) });
        expect(mirrorOf(drumsOf(song))).not.toBeNull();

        player.setView({ notation: "tab", rhythm: false });
        expect(mirrorOf(drumsOf(song))).not.toBeNull();
      });

      it("keeps a drum track that is shown as Tab", async () => {
        const tabOnly = { notation: "tab", rhythm: false } as const;
        const { score: song } = await setup({
          layout: "horizontal",
          stack: stackOf([both, tabOnly]),
        });

        expect(mirrorOf(drumsOf(song))).not.toBeNull();
        expect(drumsOf(song).staves[0]!.showStandardNotation).toBe(false);
      });

      it("is dropped again when only the guitar is drawn, and built when the layout changes", async () => {
        const { player, score: song } = await setup({ stack: stackOf([both, both]) });
        // Page layout: only the guitar is drawn.
        expect(mirrorOf(drumsOf(song))).toBeNull();

        player.setLayout("horizontal");
        expect(mirrorOf(drumsOf(song))).not.toBeNull();

        player.setStack({ indexes: [0], views: [both] });
        expect(mirrorOf(drumsOf(song))).toBeNull();
      });
    });
  });

  it("re-renders for notation and layout changes without touching playback", async () => {
    const { player, api, score, setPlaying } = await readySetup();
    setPlaying(true);

    player.setView({ notation: "score", rhythm: false });
    expect(score.tracks[0]!.staves[0]!.showTablature).toBe(false);
    expect(api.settings.notation.rhythmMode).toBe(TabRhythmMode.Hidden);

    player.setLayout("horizontal");
    player.showTrack(2, { notation: "score", rhythm: false });

    expect(api.settings.display.layoutMode).toBe(LayoutMode.Horizontal);
    expect(api.render).toHaveBeenCalledTimes(2);
    expect(api.loadMidiForScore).not.toHaveBeenCalled();
    expect(api.pause).not.toHaveBeenCalled();
    expect(api.stop).not.toHaveBeenCalled();
  });

  it("only plays once playback is ready", async () => {
    const { player, api, becomeReady } = await setup();

    player.playPause();
    expect(api.playPause).not.toHaveBeenCalled();

    becomeReady();
    player.playPause();
    player.stop();
    expect(api.playPause).toHaveBeenCalledOnce();
    expect(api.stop).toHaveBeenCalledOnce();
  });

  it("seeks to the start of a bar", async () => {
    const { player, api, score, callbacks } = await setup();

    player.seekToBar(2);

    expect(api.tickCache!.getMasterBarStart).toHaveBeenCalledWith(score.masterBars[2]);
    expect(api.tickPosition).toBe(7680);
    expect(callbacks.onBarChange).toHaveBeenCalledWith(2);

    player.seekToBar(99);
    expect(callbacks.onBarChange).toHaveBeenCalledOnce();
  });

  describe("switching SoundFonts", () => {
    it("loads a SoundFont the user added from the app data folder, not from the web (#81)", async () => {
      const { player, api } = await readySetup();

      await player.setSoundFont("stored:my-bank");
      await flush();

      expect(readStoredSoundFont).toHaveBeenCalledWith("my-bank");
      expect(fetch).not.toHaveBeenCalledWith("stored:my-bank");
      expect(api.resetSoundFonts).toHaveBeenCalledOnce();
      expect(api.loadSoundFont).toHaveBeenCalledExactlyOnceWith(soundFont(7), false);
    });

    it("reports an added SoundFont that cannot be read and keeps the sounds (#81)", async () => {
      const { player, api, callbacks } = await readySetup();
      vi.mocked(readStoredSoundFont).mockRejectedValueOnce(new Error("The file is gone."));

      await player.setSoundFont("stored:gone");

      expect(callbacks.onSoundFontError).toHaveBeenCalledWith(
        expect.objectContaining({ message: "The file is gone." }),
        { previousKept: true },
      );
      expect(api.resetSoundFonts).not.toHaveBeenCalled();
    });

    it("keeps playing while the new sounds download", async () => {
      const { player, api, setPlaying } = await readySetup();
      setPlaying(true);

      void player.setSoundFont(FLUID);
      await flush();

      expect(api.pause).not.toHaveBeenCalled();
      expect(api.resetSoundFonts).not.toHaveBeenCalled();
    });

    it("continues playing from the same position once they are loaded", async () => {
      const { player, api, callbacks, downloads, becomeReady, setPlaying } = await readySetup();
      setPlaying(true);
      api.tickPosition = 7680;

      void player.setSoundFont(FLUID);
      await downloads.finish(FLUID);

      expect(api.pause).toHaveBeenCalledOnce();
      expect(api.resetSoundFonts).toHaveBeenCalledOnce();
      expect(api.loadSoundFont).toHaveBeenCalledExactlyOnceWith(BYTES[FLUID], false);
      expect(callbacks.onReadyChange).toHaveBeenLastCalledWith(false);

      setPlaying(false);
      api.tickPosition = 0; // alphaTab reloads the song with the new sounds
      becomeReady();

      expect(api.tickPosition).toBe(7680);
      expect(callbacks.onReadyChange).toHaveBeenLastCalledWith(true);
      expect(api.play).toHaveBeenCalledOnce();

      api.tickPosition = 960;
      becomeReady(); // later reloads (e.g. pan) keep their own position and state
      expect(api.tickPosition).toBe(960);
      expect(api.play).toHaveBeenCalledOnce();
    });

    it("keeps showing the position while the new sounds load", async () => {
      const { player, api, callbacks, downloads, becomeReady } = await readySetup();
      const position = (currentTime: number) =>
        api.playerPositionChanged.trigger({
          currentTime,
          endTime: 12_000,
          originalTempo: 60,
          modifiedTempo: 60,
        });
      position(5_000);
      api.tickPosition = 4800;

      void player.setSoundFont(FLUID);
      await downloads.finish(FLUID);
      position(0); // alphaTab rewinds while it reloads
      becomeReady();
      position(5_000); // after the position is restored

      expect(callbacks.onPositionChange.mock.calls.map(([p]) => p.currentMs)).toEqual([5_000]);
    });

    it("stays paused after switching while paused", async () => {
      const { player, api, downloads, becomeReady } = await readySetup();
      api.tickPosition = 3840;

      void player.setSoundFont(FLUID);
      await downloads.finish(FLUID);
      api.tickPosition = 0;
      becomeReady();

      expect(api.tickPosition).toBe(3840);
      expect(api.play).not.toHaveBeenCalled();
    });

    it("loads only the latest choice when switching quickly", async () => {
      const { player, api, downloads, becomeReady, setPlaying } = await readySetup();
      setPlaying(true);
      api.tickPosition = 4800;

      void player.setSoundFont(FLUID);
      void player.setSoundFont(SONIVOX);
      await downloads.finish(SONIVOX);
      await downloads.finish(FLUID); // finishes last, but was replaced

      expect(api.loadSoundFont).toHaveBeenCalledExactlyOnceWith(BYTES[SONIVOX], false);
      setPlaying(false);
      api.tickPosition = 0;
      becomeReady();
      expect(api.tickPosition).toBe(4800);
      expect(api.play).toHaveBeenCalledOnce();
    });

    it("keeps playing when switched again right after resuming", async () => {
      const { player, api, downloads, becomeReady, setPlaying } = await readySetup();
      setPlaying(true);
      api.tickPosition = 4800;

      void player.setSoundFont(FLUID);
      await downloads.finish(FLUID);
      setPlaying(false); // the pause for loading
      becomeReady(); // resumes: play() is sent, alphaTab's "playing" event is still on its way
      expect(api.play).toHaveBeenCalledOnce();

      void player.setSoundFont(SONIVOX);
      await downloads.finish(SONIVOX);
      becomeReady();

      expect(api.play).toHaveBeenCalledTimes(2); // continues after the second switch too
    });

    it("counts a just-pressed Play when switching sounds", async () => {
      const { player, api, downloads, becomeReady } = await readySetup();

      player.playPause(); // "playing" event from alphaTab not here yet
      void player.setSoundFont(FLUID);
      await downloads.finish(FLUID);
      becomeReady();

      expect(api.play).toHaveBeenCalledOnce();
    });

    it("keeps the original position if switched again while loading", async () => {
      const { player, api, downloads, becomeReady, setPlaying } = await readySetup();
      setPlaying(true);
      api.tickPosition = 4800;

      void player.setSoundFont(FLUID);
      await downloads.finish(FLUID);
      setPlaying(false);
      api.tickPosition = 0; // reported while loading
      void player.setSoundFont(SONIVOX);
      await downloads.finish(SONIVOX);
      becomeReady();

      expect(api.tickPosition).toBe(4800);
      expect(api.play).toHaveBeenCalledOnce();
    });

    it("follows seeking and stopping while the sounds load", async () => {
      const { player, api, downloads, becomeReady, setPlaying } = await readySetup();
      setPlaying(true);
      api.tickPosition = 960;

      void player.setSoundFont(FLUID);
      await downloads.finish(FLUID);
      player.seekToBar(1);
      becomeReady();
      expect(api.tickPosition).toBe(3840);

      void player.setSoundFont(SONIVOX);
      await downloads.finish(SONIVOX);
      player.stop();
      api.play.mockClear();
      becomeReady();
      expect(api.tickPosition).toBe(0);
      expect(api.play).not.toHaveBeenCalled();
    });

    it("reports a failed download and keeps the current sounds", async () => {
      const { player, api, callbacks, downloads } = await readySetup();

      void player.setSoundFont(FLUID);
      await downloads.fail(FLUID);

      expect(callbacks.onSoundFontError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("404") }),
        { previousKept: true },
      );
      expect(api.resetSoundFonts).not.toHaveBeenCalled();
      expect(callbacks.onReadyChange).not.toHaveBeenCalled();

      void player.setSoundFont(FLUID);
      await downloads.error(FLUID);
      expect(callbacks.onSoundFontError).toHaveBeenLastCalledWith(new TypeError("offline"), {
        previousKept: true,
      });
    });

    it("reports when no sounds are loaded at all", async () => {
      const { callbacks, downloads } = await setup();

      await downloads.fail(SONIVOX);

      expect(callbacks.onSoundFontError).toHaveBeenCalledWith(expect.any(Error), {
        previousKept: false,
      });
    });

    it("refuses a download that is not a SoundFont", async () => {
      const { player, api, callbacks, downloads } = await readySetup();

      void player.setSoundFont(FLUID);
      await downloads.html(FLUID);

      expect(callbacks.onSoundFontError).toHaveBeenCalledWith(
        new Error(`${FLUID} is not a SoundFont.`),
        { previousKept: true },
      );
      expect(api.loadSoundFont).not.toHaveBeenCalled();
    });

    it("ignores failures of a replaced download", async () => {
      const { player, callbacks, downloads } = await readySetup();

      void player.setSoundFont(FLUID);
      void player.setSoundFont(SONIVOX);
      await downloads.fail(FLUID);

      expect(callbacks.onSoundFontError).not.toHaveBeenCalled();
    });

    it("does nothing once the player is destroyed", async () => {
      const { player, api, downloads } = await readySetup();

      void player.setSoundFont(FLUID);
      player.destroy();
      await downloads.finish(FLUID);

      expect(api.destroy).toHaveBeenCalled();
      expect(api.loadSoundFont).not.toHaveBeenCalled();
    });

    it("reports SoundFonts the synthesizer can't read separately from other errors", async () => {
      const { api, callbacks } = await setup();
      const soundFontError = new Error("bad SoundFont");
      const renderError = new Error("render");

      // alphaTab forwards SoundFont failures to `error` first.
      api.error.trigger(soundFontError);
      api.player.soundFontLoadFailed.trigger(soundFontError);
      api.error.trigger(renderError);
      await Promise.resolve();

      expect(callbacks.onSoundFontError).toHaveBeenCalledExactlyOnceWith(soundFontError, {
        previousKept: false,
      });
      expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(renderError);
    });
  });

  describe("practice tools", () => {
    it("loops whole bars and starts at the loop", async () => {
      const { player, api, score } = await readySetup();

      player.setLoop({ start: 1, end: 2 });

      expect(api.isLooping).toBe(true);
      expect(api.playbackRange).toMatchObject({ startTick: 3840, endTick: 11520 });
      expect(api.tickPosition).toBe(3840); // was before the loop
      const guitar = score.tracks[0]!.staves[0]!;
      expect(api.highlightPlaybackRange).toHaveBeenCalledWith(
        guitar.bars[1]!.voices[0]!.beats[0],
        guitar.bars[2]!.voices[0]!.beats.at(-1),
      );

      api.tickPosition = 5000;
      player.setLoop({ start: 1, end: 3 });
      expect(api.tickPosition).toBe(5000); // inside the loop: stays

      player.setLoop(null);
      expect(api.isLooping).toBe(false);
      expect(api.playbackRange).toBeNull();
      expect(api.clearPlaybackRangeHighlight).toHaveBeenCalled();
    });

    describe("restart after Stop (#93)", () => {
      it("sends the next Play back to the loop start after Stop", async () => {
        const { player, api } = await readySetup();
        player.setRestartOnStop(true);
        player.setLoop({ start: 1, end: 2 });
        api.tickPosition = 5000;

        expect(player.stop()).toBe(true);
        expect(api.tickPosition).toBe(3840);
      });

      it("leaves Pause alone, so it resumes where it was", async () => {
        const { player, api } = await readySetup();
        player.setRestartOnStop(true);
        player.setLoop({ start: 1, end: 2 });
        player.playPause();
        api.tickPosition = 5000;
        player.playPause();

        expect(api.tickPosition).toBe(5000);
      });

      it("respects a seek made after Stop", async () => {
        const { player, api } = await readySetup();
        player.setRestartOnStop(true);
        player.setLoop({ start: 1, end: 2 });
        player.stop();
        player.seekToBar(2);
        // Loop edited afterwards: the explicit seek stays.
        player.setLoop({ start: 1, end: 3 });

        expect(api.tickPosition).toBe(7680);
      });

      it("does nothing without a loop, or when the option is off", async () => {
        const { player, api } = await readySetup();
        player.setRestartOnStop(true);
        api.tickPosition = 5000;
        expect(player.stop()).toBe(false);

        player.setLoop({ start: 1, end: 2 });
        api.tickPosition = 5000;
        player.setRestartOnStop(false);
        const before = api.tickPosition;
        expect(player.stop()).toBe(false);
        expect(api.tickPosition).toBe(before);
      });

      it("uses the new loop start when the loop changes after Stop", async () => {
        const { player, api } = await readySetup();
        player.setRestartOnStop(true);
        player.setLoop({ start: 1, end: 2 });
        api.tickPosition = 5000;
        player.stop();

        player.setLoop({ start: 2, end: 3 });
        expect(api.tickPosition).toBe(7680);
      });
    });

    it("applies a loop set before the song is loaded once it is", async () => {
      const { player, api, becomeReady } = await setup();
      const cache = api.tickCache;
      api.tickCache = null;

      player.setLoop({ start: 3, end: 3 });
      expect(api.playbackRange).toBeNull();

      api.tickCache = cache;
      becomeReady();
      expect(api.playbackRange).toMatchObject({ startTick: 11520, endTick: 15360 });
    });

    it("reports bars dragged across in the score, snapped to whole bars", async () => {
      const { player, api, callbacks } = await readySetup();

      api.playbackRangeChanged.trigger({ playbackRange: { startTick: 4000, endTick: 9000 } });
      expect(callbacks.onRangeSelect).toHaveBeenLastCalledWith({ start: 1, end: 2 });
      expect(api.isLooping).toBe(false); // selecting alone doesn't loop

      api.playbackRangeChanged.trigger({ playbackRange: null });
      expect(callbacks.onRangeSelect).toHaveBeenLastCalledWith(null);

      player.setLoop({ start: 0, end: 0 });
      // The synthesizer reports the loop back: that's not a new selection.
      api.playbackRangeChanged.trigger({ playbackRange: { startTick: 0, endTick: 3840 } });
      expect(api.playbackRange).toMatchObject({ startTick: 0, endTick: 3840 });

      api.playbackRangeChanged.trigger({ playbackRange: { startTick: 8000, endTick: 12000 } });
      expect(api.playbackRange).toMatchObject({ startTick: 7680, endTick: 15360 });
      // A range ending exactly at a bar line doesn't include the next bar.
      api.playbackRangeChanged.trigger({ playbackRange: { startTick: 0, endTick: 7680 } });
      expect(callbacks.onRangeSelect).toHaveBeenLastCalledWith({ start: 0, end: 1 });

      // A click clears alphaTab's range, but the loop stays.
      api.playbackRange = null;
      api.playbackRangeChanged.trigger({ playbackRange: null });
      expect(api.playbackRange).toMatchObject({ startTick: 0, endTick: 7680 });
    });

    it("reports each restart of the loop (for the Speed Trainer)", async () => {
      const { player, api, callbacks } = await readySetup();
      api.playerFinished.trigger();
      expect(callbacks.onLoopRestart).not.toHaveBeenCalled(); // the song ended

      player.setLoop({ start: 0, end: 1 });
      api.playerFinished.trigger();
      expect(callbacks.onLoopRestart).toHaveBeenCalledOnce();
    });

    it("sets the speed, metronome and count-in", async () => {
      const { player, api } = await readySetup();
      player.setSpeed(75);
      player.setMetronome(true);
      player.setCountIn(true);
      expect(api.playbackSpeed).toBe(0.75);
      expect(api.metronomeVolume).toBe(1);
      // The synthesizer only counts one bar: the player clicks its own count-in.
      expect(api.countInVolume).toBe(0);
      player.setMetronome(false);
      player.setCountIn(false);
      expect(api.metronomeVolume).toBe(0);
      expect(api.countInVolume).toBe(0);
    });

    describe("count-in on the synthesizer (#182)", () => {
      // Fake timers go on after the player is set up: its setup waits on real timers.
      beforeEach(() => vi.mocked(playCountInClicks).mockClear());
      afterEach(() => vi.useRealTimers());

      it("clicks the chosen beats, then starts playing", async () => {
        const { player, api } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(true, 6);
        player.playPause();

        // 4/4 at 120 BPM: a beat lasts half a second.
        expect(playCountInClicks).toHaveBeenCalledWith(6, expect.any(Number), 1, "classic");
        const beatSeconds = vi.mocked(playCountInClicks).mock.calls[0]![1];
        expect(api.playPause).not.toHaveBeenCalled();
        vi.advanceTimersByTime(6 * beatSeconds * 1000 - 50);
        expect(api.playPause).not.toHaveBeenCalled();
        vi.advanceTimersByTime(100);
        expect(api.playPause).toHaveBeenCalledOnce();
      });

      it("counts in one bar when no number of beats is given", async () => {
        const { player } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(true);
        player.playPause();
        expect(playCountInClicks).toHaveBeenCalledWith(4, expect.any(Number), 1, "classic");
      });

      it("shows Pause while the clicks sound and Play again when they are cancelled (#182)", async () => {
        const { player, callbacks } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(true, 2);
        player.playPause();
        expect(callbacks.onPlayingChange).toHaveBeenLastCalledWith(true);
        player.playPause();
        expect(callbacks.onPlayingChange).toHaveBeenLastCalledWith(false);
      });

      it("does not start playing when paused or stopped during the count-in", async () => {
        const { player, api } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(true, 2);
        player.playPause();
        player.playPause(); // pause
        vi.runAllTimers();
        expect(api.playPause).not.toHaveBeenCalled();

        player.playPause();
        player.stop();
        vi.runAllTimers();
        expect(api.playPause).not.toHaveBeenCalled();
      });

      it("lets a running count-in finish when the setting is switched off (#182)", async () => {
        const { player, api } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(true, 2);
        player.playPause();
        player.setCountIn(false); // e.g. the tour or a menu command, while the clicks sound
        expect(api.playPause).not.toHaveBeenCalled();
        vi.runAllTimers();
        expect(api.playPause).toHaveBeenCalledOnce(); // the song still starts after the clicks
      });

      it("shows Pause while the clicks sound and Play again when they are cancelled (#182)", async () => {
        const { player, callbacks } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(true, 2);
        player.playPause();
        expect(callbacks.onPlayingChange).toHaveBeenLastCalledWith(true);
        player.playPause();
        expect(callbacks.onPlayingChange).toHaveBeenLastCalledWith(false);
      });

      it("does not start playing when paused or stopped during the count-in", async () => {
        const { player, api } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(true, 2);
        player.playPause();
        player.playPause(); // pause
        vi.runAllTimers();
        expect(api.playPause).not.toHaveBeenCalled();

        player.playPause();
        player.stop();
        vi.runAllTimers();
        expect(api.playPause).not.toHaveBeenCalled();
      });

      it("plays at once with the count-in off", async () => {
        const { player, api } = await readySetup();
        vi.useFakeTimers();
        player.setCountIn(false, 6);
        player.playPause();
        expect(playCountInClicks).not.toHaveBeenCalled();
        expect(api.playPause).toHaveBeenCalledOnce();
      });
    });

    describe("metronome sounds on the synthesizer (#182)", () => {
      const tick = (numerator: number) => ({
        events: [{ isMetronome: true, metronomeNumerator: numerator }],
      });

      beforeEach(() => vi.mocked(playClick).mockClear());

      it("keeps alphaTab's own click for Classic", async () => {
        const { player, api } = await readySetup();
        player.setMetronome(true, 2, "classic");
        expect(api.metronomeVolume).toBe(2);
        api.midiEventsPlayed.trigger(tick(0) as never);
        expect(playClick).not.toHaveBeenCalled();
      });

      it("plays the other sounds itself, accenting the first beat, and silences alphaTab's click", async () => {
        const { player, api } = await readySetup();
        player.setMetronome(true, 2, "cowbell");
        expect(api.metronomeVolume).toBe(0);
        expect(api.midiEventsPlayedFilter).toEqual([midi.MidiEventType.AlphaTabMetronome]);

        api.midiEventsPlayed.trigger(tick(0) as never);
        api.midiEventsPlayed.trigger(tick(2) as never);
        // Nothing has played yet, so the clicks cannot be placed on the audio timeline: now.
        expect(vi.mocked(playClick).mock.calls).toEqual([
          ["cowbell", true, 2, undefined],
          ["cowbell", false, 2, undefined],
        ]);
      });

      describe("placed on the audio timeline from each click's tick (#258)", () => {
        const LATENCY_MS = 50;
        let now = 1_000;
        /** alphaTab's MIDI: 120 beats a minute, 960 ticks a quarter (a tick is 0.52 ms). */
        const midiFile = () => {
          const file = new midi.MidiFile();
          file.division = 960;
          file.addEvent(new midi.TempoChangeEvent(0, 500_000));
          return file;
        };
        const click = (at: number) => ({
          events: [{ isMetronome: true, metronomeNumerator: 1, tick: at }],
        });
        const position = (api: FakeAlphaTabApi, currentTime: number) =>
          api.playerPositionChanged.trigger({
            currentTime,
            endTime: 60_000,
            currentTick: 0,
            originalTempo: 120,
            modifiedTempo: 120,
          });
        const heardAt = () => vi.mocked(playClick).mock.calls.at(-1)?.[3];

        async function clicking() {
          const context = await readySetup();
          window.__smartBeatOutputLatencyMs = LATENCY_MS;
          now = 1_000;
          vi.spyOn(performance, "now").mockImplementation(() => now);
          (context.api as unknown as { tickCache: unknown }).tickCache = null;
          context.api.midiLoad.trigger(midiFile());
          context.player.setMetronome(true, 1, "cowbell");
          context.setPlaying(true);
          vi.mocked(playClick).mockClear();
          return context;
        }

        afterEach(() => {
          delete window.__smartBeatOutputLatencyMs;
          vi.restoreAllMocks();
        });

        it("is heard when the notes of its tick are", async () => {
          const { api } = await clicking();
          position(api, 2_000); // the synthesizer renders 2 s into the song now (1 000 ms)
          now = 1_010;
          api.midiEventsPlayed.trigger(click(3_840) as never); // 2 000 ms into the song
          expect(heardAt()).toBeCloseTo(1_000 + LATENCY_MS, 6);
        });

        it("keeps its time when the event reaches a busy page late", async () => {
          const { api } = await clicking();
          position(api, 2_000);
          now = 1_300;
          api.midiEventsPlayed.trigger(click(3_840) as never);
          // Not 300 ms late: the audio timeline is told the moment it was due (or plays it at once).
          expect(heardAt()).toBeCloseTo(1_000 + LATENCY_MS, 6);
        });

        it("follows the playback speed", async () => {
          const { api } = await clicking();
          api.playbackSpeed = 0.5;
          position(api, 2_100);
          now = 1_010;
          api.midiEventsPlayed.trigger(click(3_840) as never); // 100 song ms earlier: 200 ms at half speed
          expect(heardAt()).toBeCloseTo(800 + LATENCY_MS, 6);
        });

        it("is placed right after a loop restarted", async () => {
          const { api } = await clicking();
          position(api, 2_000);
          now = 1_100;
          position(api, 0); // the loop went back to the start of the song
          now = 1_105;
          api.midiEventsPlayed.trigger(click(0) as never);
          expect(heardAt()).toBeCloseTo(1_100 + LATENCY_MS, 6);
        });

        it("sounds at once before anything was reported", async () => {
          const { api } = await clicking();
          api.midiEventsPlayed.trigger(click(0) as never);
          expect(heardAt()).toBeUndefined();
        });
      });

      it("stops clicking when the metronome is switched off", async () => {
        const { player, api } = await readySetup();
        player.setMetronome(true, 1, "bell");
        player.setMetronome(false, 1, "bell");
        api.midiEventsPlayed.trigger(tick(0) as never);
        expect(playClick).not.toHaveBeenCalled();
        expect(api.midiEventsPlayedFilter).toEqual([]);
      });
    });

    it("lets the metronome click louder than the master volume (#182)", async () => {
      const { player, api } = await readySetup();
      player.setMetronome(true, 2.5);
      expect(api.metronomeVolume).toBe(2.5);
    });
  });

  describe("editing", () => {
    it("takes over clicks in edit mode", async () => {
      const { player, api } = await readySetup();
      player.setEditing(true);
      expect(api.settings.player.enableUserInteraction).toBe(false);
      expect(api.updateSettings).toHaveBeenCalled();
      player.setEditing(false);
      expect(api.settings.player.enableUserInteraction).toBe(true);
    });

    it("reports clicked beats and notes, with Shift", async () => {
      const { player, api, score, callbacks, element } = await readySetup();
      const beat = score.tracks[0]!.staves[0]!.bars[1]!.voices[0]!.beats[2]!;

      element.dispatchEvent(new PointerEvent("pointerdown", { shiftKey: true }));
      api.beatMouseDown.trigger(beat);
      api.noteMouseDown.trigger(beat.notes[0]);
      await Promise.resolve();

      expect(callbacks.onBeatClick).toHaveBeenCalledWith({
        beat,
        note: beat.notes[0],
        extend: true,
        line: null, // not a click on the drum tab
      });
      expect(callbacks.onActiveBeatsChange).toHaveBeenCalledWith([beat]);
      expect(api.tickPosition).toBe(0); // alphaTab moves the cursor itself...

      player.setEditing(true);
      api.beatMouseDown.trigger(beat);
      expect(api.tickPosition).toBe(3840 + 2 * 960); // ...but not in edit mode
      api.beatMouseMove.trigger(beat);
      expect(callbacks.onBeatDrag).toHaveBeenCalledWith(beat);
    });

    it("reports the drum tab line clicked whichever staff's beat alphaTab reports (#228)", async () => {
      // "Score + tab": the drum staff above, its tab strip (the mirror) below.
      const { api, score, callbacks, element } = await readySetup({ trackIndex: 2 });
      const drums = score.tracks[2]!;
      const beat = drums.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
      const mirror = mirrorOf(drums)!.bars[0]!.voices[0]!.beats[0]!;
      // Six tab lines from y = 100 (top line, 6) to y = 150 (bottom line, 1).
      api.boundsLookup = {
        findBeats: vi.fn((b: unknown) =>
          b === mirror ? [{ barBounds: { visualBounds: { x: 0, y: 100, w: 100, h: 50 } } }] : [],
        ),
      };
      const click = async (clientY: number) => {
        callbacks.onBeatClick.mockClear();
        element.dispatchEvent(new PointerEvent("pointerdown", { clientY }));
        // alphaTab picks the beat by x alone: a click on the tab strip reports the drum staff's.
        api.beatMouseDown.trigger(beat);
        await Promise.resolve();
        return callbacks.onBeatClick.mock.calls[0]?.[0];
      };

      // The second line from the top, with nothing written on it.
      expect(await click(111)).toEqual({ beat, note: null, extend: false, line: 5 });
      expect((await click(149))?.line).toBe(1);
      // On the drum staff above the tab strip: no line.
      expect((await click(40))?.line).toBeNull();
    });

    describe("two tracks stacked in one system (#228)", () => {
      // alphaTab picks a beat by x alone among all the staves of a system, so a click on the lower
      // track's staff reports the upper track's beat. The player looks at the height too.
      const stacked = async () => {
        const setup = await readySetup();
        const upper = setup.score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
        const lower = setup.score.tracks[1]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
        const bar = (y: number, beat: unknown) => ({
          visualBounds: { x: 0, y, w: 200, h: 100 },
          findBeatAtPos: () => ({ beat }),
        });
        setup.api.boundsLookup = {
          getBeatAtPos: vi.fn(() => upper), // alphaTab: the beat with the largest x, whichever staff
          staffSystems: [
            {
              realBounds: { x: 0, y: 0, w: 200, h: 400 },
              findBarAtPos: () => ({ bars: [bar(0, upper), bar(200, lower)] }),
            },
            {
              realBounds: { x: 0, y: 500, w: 200, h: 100 },
              findBarAtPos: () => ({ bars: [bar(500, upper)] }),
            },
          ],
        } as never;
        return { ...setup, upper, lower };
      };

      it("reports the beat of the staff that was clicked", async () => {
        const { api, callbacks, element, upper, lower } = await stacked();
        const click = async (clientY: number) => {
          callbacks.onBeatClick.mockClear();
          element.dispatchEvent(new PointerEvent("pointerdown", { clientY }));
          api.beatMouseDown.trigger(upper);
          await Promise.resolve();
          return callbacks.onBeatClick.mock.calls[0]?.[0].beat;
        };

        expect(await click(50)).toBe(upper);
        expect(await click(250)).toBe(lower);
        expect(await click(160)).toBe(lower); // between the staves: the nearer one
        expect(await click(110)).toBe(upper);
      });

      it("measures the pointer from the drawing surface, which is not always at the element's edge", async () => {
        // The page layout centres the pages: the surface starts 40 px in. alphaTab counts from
        // the surface, so the beat found by x would be the neighbour's if the element's edge
        // were used (64th notes are only a few pixels wide).
        const { api, element, upper } = await stacked();
        const surface = document.createElement("div");
        surface.className = "at-surface";
        surface.getBoundingClientRect = () => ({ left: 40, top: 10 }) as DOMRect;
        element.append(surface);
        const seen: { x: number }[] = [];
        api.boundsLookup = {
          getBeatAtPos: vi.fn(() => upper),
          staffSystems: [
            {
              realBounds: { x: 0, y: 0, w: 400, h: 400 },
              findBarAtPos: (x: number) => {
                seen.push({ x });
                return {
                  bars: [
                    {
                      visualBounds: { x: 0, y: 0, w: 400, h: 400 },
                      findBeatAtPos: () => ({ beat: upper }),
                    },
                  ],
                };
              },
            },
          ],
        } as never;
        element.dispatchEvent(new PointerEvent("pointerdown", { clientX: 140, clientY: 60 }));
        api.beatMouseDown.trigger(upper);
        expect(seen).toEqual([{ x: 100 }]);
      });

      it("leaves the staves of one track to alphaTab (their beats sit a little apart)", async () => {
        const { api, callbacks, element, score, upper } = await stacked();
        const sameTrack = score.tracks[0]!.staves[0]!.bars[1]!.voices[0]!.beats[0]!;
        const bar = (y: number, beat: unknown) => ({
          visualBounds: { x: 0, y, w: 200, h: 100 },
          findBeatAtPos: () => ({ beat }),
        });
        api.boundsLookup = {
          getBeatAtPos: vi.fn(() => upper),
          staffSystems: [
            {
              realBounds: { x: 0, y: 0, w: 200, h: 400 },
              findBarAtPos: () => ({ bars: [bar(0, upper), bar(200, sameTrack)] }),
            },
          ],
        } as never;
        element.dispatchEvent(new PointerEvent("pointerdown", { clientY: 250 }));
        api.beatMouseDown.trigger(upper);
        await Promise.resolve();
        // Not the lower staff's own beat: alphaTab's answer (`upper`) stands.
        expect(callbacks.onBeatClick.mock.calls[0]?.[0].beat).toBe(upper);
      });

      it("follows a drag onto the other staff", async () => {
        const { api, callbacks, element, upper, lower } = await stacked();
        element.dispatchEvent(new PointerEvent("pointerdown", { clientY: 50 }));
        api.beatMouseDown.trigger(upper);
        element.dispatchEvent(new PointerEvent("pointermove", { clientY: 250, buttons: 1 }));
        api.beatMouseMove.trigger(upper);
        expect(callbacks.onBeatDrag).toHaveBeenLastCalledWith(lower);
      });

      it("finds the beat at a point for the right-click menu", async () => {
        const { player, upper, lower } = await stacked();
        expect(player.beatAt(10, 50)).toBe(upper);
        expect(player.beatAt(10, 250)).toBe(lower);
        expect(player.beatAt(10, 550)).toBe(upper);
        expect(player.beatAt(10, 450)).toBe(upper); // between the systems: alphaTab's answer
      });
    });

    it("reports the string line clicked on a guitar tab, not on its notation staff (#228)", async () => {
      const { api, score, callbacks, element } = await readySetup();
      const beat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
      const staff = beat.voice.bar.staff;
      staff.showTablature = true;
      staff.showStandardNotation = true;
      const strings = staff.stringTuning.tunings.length;
      // The notation staff above (y 20-60), the tab below: its top string at y = 100 and its
      // lowest at y = 150, evenly spaced.
      const bounds = (y: number, h: number) => ({
        realBounds: { x: 10, y: 0, w: 20, h: 5 },
        barBounds: { visualBounds: { x: 0, y, w: 100, h } },
      });
      api.boundsLookup = { findBeats: vi.fn(() => [bounds(100, 50), bounds(20, 40)]) };
      const gap = 50 / (strings - 1);
      const click = async (clientY: number) => {
        callbacks.onBeatClick.mockClear();
        element.dispatchEvent(new PointerEvent("pointerdown", { clientY }));
        api.beatMouseDown.trigger(beat);
        await Promise.resolve();
        return callbacks.onBeatClick.mock.calls[0]?.[0];
      };

      expect((await click(100))?.line).toBe(strings); // the top line is the highest string
      expect((await click(150))?.line).toBe(1);
      expect((await click(100 + gap + 1))?.line).toBe(strings - 1);
      // On the notation staff, or far from the tab: no line.
      expect((await click(40))?.line).toBeNull();
      expect((await click(190))?.line).toBeNull();
      // A tab alone (no notation staff): its one staff is the tab.
      staff.showStandardNotation = false;
      api.boundsLookup = { findBeats: vi.fn(() => [bounds(100, 50)]) };
      expect((await click(150))?.line).toBe(1);
      // No tab drawn: no line.
      staff.showTablature = false;
      expect((await click(150))?.line).toBeNull();
    });

    it("reports drags outside edit mode too, so the selection follows them (#53)", async () => {
      const { api, score, callbacks } = await readySetup();
      const beat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
      api.beatMouseMove.trigger(beat);
      expect(callbacks.onBeatDrag).toHaveBeenCalledWith(beat);
    });

    it("keeps a dragged range selected when there is no loop to turn off (#53)", async () => {
      const { player, api, callbacks } = await readySetup();
      const range = { startTick: 4000, endTick: 9000 };
      api.playbackRange = range as never;
      api.playbackRangeChanged.trigger({ playbackRange: range });
      // The practice state takes the range and turns the (already off) loop off.
      player.setLoop(null);
      expect(api.playbackRange).toBe(range);
      expect(api.clearPlaybackRangeHighlight).not.toHaveBeenCalled();

      player.clearSelection();
      expect(api.playbackRange).toBeNull();
      expect(api.clearPlaybackRangeHighlight).toHaveBeenCalled();
      expect(callbacks.onRangeSelect).toHaveBeenLastCalledWith(null);
    });

    describe("playing from the edit cursor (#228)", () => {
      const beatOf = (score: { tracks: Track[] }, bar: number, index: number) =>
        score.tracks[0]!.staves[0]!.bars[bar]!.voices[0]!.beats[index]!;

      it("starts at the cursor beat and plays on to the end of the song", async () => {
        const { player, api, score } = await readySetup();
        player.setEditing(true);

        player.playFrom(beatOf(score, 1, 2));

        expect(api.tickPosition).toBe(3840 + 2 * 960);
        expect(api.playbackRange).toBeNull();
        expect(api.playPause).toHaveBeenCalledOnce();
        expect(player.isPlaying()).toBe(true);
      });

      it("plays only the selected beats, then stops back at the first one", async () => {
        const { player, api, score, setPlaying } = await readySetup();
        player.setEditing(true);
        const position = (currentTick: number) =>
          api.playerPositionChanged.trigger({
            currentTime: 0,
            endTime: 12_000,
            currentTick,
            originalTempo: 60,
            modifiedTempo: 60,
          });

        player.playFrom(beatOf(score, 0, 1), beatOf(score, 1, 0));
        setPlaying(true);
        expect(api.tickPosition).toBe(960);
        expect(api.playPause).toHaveBeenCalledOnce();

        // To the end of the last selected beat (a quarter note here), and not one tick more.
        position(3840 + 959);
        expect(api.playPause).toHaveBeenCalledOnce();
        position(3840 + 960);
        expect(api.playPause).toHaveBeenCalledTimes(2);
        expect(player.isPlaying()).toBe(false);
        expect(api.tickPosition).toBe(960);
        expect(api.playbackRange).toBeNull(); // alphaTab's range is left alone

        // Plain Play afterwards plays on to the end of the song.
        setPlaying(false);
        player.playPause();
        setPlaying(true);
        position(3840 * 3);
        expect(api.playPause).toHaveBeenCalledTimes(3);
        expect(player.isPlaying()).toBe(true);
      });

      it("forgets the selection when paused before its end", async () => {
        const { player, api, score, setPlaying } = await readySetup();
        player.playFrom(beatOf(score, 0, 0), beatOf(score, 0, 1));
        setPlaying(true);
        setPlaying(false);
        player.playPause();
        setPlaying(true);
        api.playerPositionChanged.trigger({
          currentTime: 0,
          endTime: 12_000,
          currentTick: 3840,
          originalTempo: 60,
          modifiedTempo: 60,
        });
        expect(player.isPlaying()).toBe(true);
      });

      it("forgets the selection when the user moves the cursor while it plays", async () => {
        const { player, api, score, setPlaying } = await readySetup();
        player.playFrom(beatOf(score, 0, 0), beatOf(score, 0, 1));
        setPlaying(true);
        player.seekToBeat(beatOf(score, 1, 2)); // past the selection's end
        api.playerPositionChanged.trigger({
          currentTime: 0,
          endTime: 12_000,
          currentTick: 3840 + 2 * 960,
          originalTempo: 60,
          modifiedTempo: 60,
        });
        expect(player.isPlaying()).toBe(true);
        expect(api.playPause).toHaveBeenCalledOnce();
      });

      it("keeps looping while a loop is on", async () => {
        const { player, api, score, setPlaying } = await readySetup();
        player.setEditing(true);
        player.setLoop({ start: 0, end: 1 });

        player.playFrom(beatOf(score, 0, 1), beatOf(score, 0, 2));
        setPlaying(true);
        api.playerPositionChanged.trigger({
          currentTime: 0,
          endTime: 12_000,
          currentTick: 3840,
          originalTempo: 60,
          modifiedTempo: 60,
        });

        expect(api.playbackRange).toMatchObject({ startTick: 0, endTick: 7680 });
        expect(api.playPause).toHaveBeenCalledOnce();
        expect(player.isPlaying()).toBe(true);
      });

      it("makes the MIDI of the last edits before finding the beat", async () => {
        const { player, api, score, mix } = await readySetup();
        player.setEditing(true);
        player.refresh({ trackIndex: 0, view: { notation: "score-tab", rhythm: false }, mix });
        expect(api.loadMidiForScore).not.toHaveBeenCalled(); // waits for the typing to pause

        player.playFrom(beatOf(score, 1, 0));

        expect(api.loadMidiForScore).toHaveBeenCalledOnce();
        expect(api.loadMidiForScore.mock.invocationCallOrder[0]).toBeLessThan(
          api.tickCache!.getBeatStart.mock.invocationCallOrder[0]!,
        );
      });

      it("does nothing while playing or before the sounds are loaded", async () => {
        const { player, api, score, setPlaying } = await readySetup();
        setPlaying(true);
        player.playFrom(beatOf(score, 1, 0));
        expect(api.playPause).not.toHaveBeenCalled();

        const loading = await setup();
        loading.player.playFrom(beatOf(loading.score, 1, 0));
        expect(loading.api.playPause).not.toHaveBeenCalled();
      });
    });

    it("reports the shown track's beats being played", async () => {
      const { api, score, callbacks, setPlaying } = await readySetup();
      const guitarBeat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
      const bassBeat = score.tracks[1]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;

      api.activeBeatsChanged.trigger({ activeBeats: [guitarBeat, bassBeat] });
      expect(callbacks.onActiveBeatsChange).not.toHaveBeenCalled(); // paused

      setPlaying(true);
      api.activeBeatsChanged.trigger({ activeBeats: [guitarBeat, bassBeat] });
      expect(callbacks.onActiveBeatsChange).toHaveBeenCalledWith([guitarBeat]);
    });

    it("re-renders quietly after edits and regenerates the MIDI", async () => {
      const { player, api, score, mix, callbacks, setPlaying } = await readySetup();
      vi.useFakeTimers();

      player.refresh({ trackIndex: 1, view: { notation: "tab", rhythm: true }, mix });
      api.renderStarted.trigger(false);
      api.renderFinished.trigger({});

      expect(api.renderTracks).toHaveBeenCalledWith([score.tracks[1]]);
      expect(score.tracks[1]!.staves[0]!.showStandardNotation).toBe(false);
      expect(callbacks.onRenderingChange).not.toHaveBeenCalled();
      // The MIDI follows once the edits pause (not for every key).
      expect(api.loadMidiForScore).not.toHaveBeenCalled();
      vi.advanceTimersByTime(300);
      expect(api.loadMidiForScore).toHaveBeenCalledOnce();

      // During playback, the MIDI waits for the next pause.
      setPlaying(true);
      player.refresh({ trackIndex: 1, view: { notation: "tab", rhythm: true }, mix });
      vi.advanceTimersByTime(300);
      expect(api.loadMidiForScore).toHaveBeenCalledOnce();
      setPlaying(false);
      expect(api.loadMidiForScore).toHaveBeenCalledTimes(2);
      api.renderFinished.trigger({});

      // Other renders still show "Rendering…".
      api.renderStarted.trigger(false);
      expect(callbacks.onRenderingChange).toHaveBeenCalledWith(true);
      vi.useRealTimers();
    });

    it("keeps playing through edits from the other players of an Edit together session (#281)", async () => {
      const { player, api, mix, setPlaying } = await readySetup();
      vi.useFakeTimers();
      setPlaying(true);
      // Someone else's edits arrive one after another while this player plays on its own.
      for (let i = 0; i < 3; i++) {
        player.refresh({ trackIndex: 0, view: { notation: "score-tab", rhythm: false }, mix });
        vi.advanceTimersByTime(400);
      }
      // Nothing stops, pauses or starts the song again; the new music waits for the next pause.
      expect(api.pause).not.toHaveBeenCalled();
      expect(api.stop).not.toHaveBeenCalled();
      expect(api.play).not.toHaveBeenCalled();
      expect(api.playPause).not.toHaveBeenCalled();
      expect(api.loadMidiForScore).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it("makes the MIDI once for a burst of edits, and before playing", async () => {
      const { player, api, mix } = await readySetup();
      vi.useFakeTimers();
      for (let i = 0; i < 5; i++) {
        player.refresh({ trackIndex: 0, view: { notation: "score-tab", rhythm: false }, mix });
        vi.advanceTimersByTime(50);
      }
      expect(api.loadMidiForScore).not.toHaveBeenCalled();
      vi.advanceTimersByTime(300);
      expect(api.loadMidiForScore).toHaveBeenCalledOnce();

      player.refresh({ trackIndex: 0, view: { notation: "score-tab", rhythm: false }, mix });
      player.playPause(); // Space right after typing: the new music plays
      expect(api.loadMidiForScore).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it("doesn't start playing again when the music changes right after a pause", async () => {
      const { player, api, mix, becomeReady, setPlaying } = await readySetup();
      vi.useFakeTimers();
      setPlaying(true);

      player.playPause(); // alphaTab reports the pause a moment later
      player.refresh({ trackIndex: 0, view: { notation: "score-tab", rhythm: false }, mix });
      vi.advanceTimersByTime(300);
      becomeReady();
      vi.useRealTimers();

      expect(api.loadMidiForScore).toHaveBeenCalledOnce();
      expect(api.play).not.toHaveBeenCalled();
    });

    it("ignores a refresh for a track that no longer exists", async () => {
      const { player, api, mix } = await readySetup();
      player.refresh({ trackIndex: 9, view: { notation: "tab", rhythm: false }, mix });
      expect(api.renderTracks).not.toHaveBeenCalled();
    });

    it("tells where beats and notes are drawn", async () => {
      const { player, api, score } = await readySetup();
      const beat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
      const note = beat.notes[0]!;
      expect(player.beatRects(beat)).toEqual([]); // not rendered yet

      api.boundsLookup = {
        findBeats: vi.fn(() => [
          {
            realBounds: { x: 10, y: 0, w: 20, h: 5 },
            barBounds: { visualBounds: { x: 0, y: 40, w: 100, h: 80 } },
            notes: [{ note, noteHeadBounds: { x: 12, y: 60, w: 6, h: 8 } }],
          },
        ]),
      };

      expect(player.beatRects(beat)).toEqual([{ x: 10, y: 40, w: 20, h: 80 }]);
      // A staff without a tab: the notehead on the standard staff.
      const staff = beat.voice.bar.staff;
      staff.showTablature = false;
      expect(player.noteRects(note)).toEqual([
        { rect: { x: 12, y: 60, w: 6, h: 8 }, staff: "score" },
      ]);
      expect(player.noteRects(cloneNote(note))).toEqual([]); // not drawn
      expect(player.stringLineRect(beat, 1, 6)).toBeNull(); // no tab staff
    });

    it("tags what is drawn on the tab and the standard staff, and finds a string's band", async () => {
      const { player, api, score } = await readySetup();
      const beat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
      const note = beat.notes[0]!;
      const staff = beat.voice.bar.staff;
      staff.showTablature = true;
      staff.showStandardNotation = true;
      // The notation is drawn above the tab.
      const tab = {
        beat,
        realBounds: { x: 10, y: 0, w: 20, h: 5 },
        barBounds: { visualBounds: { x: 0, y: 100, w: 100, h: 50 } },
        notes: [{ note, noteHeadBounds: { x: 12, y: 120, w: 6, h: 8 } }],
      };
      const notation = {
        beat,
        realBounds: { x: 10, y: 0, w: 20, h: 5 },
        barBounds: { visualBounds: { x: 0, y: 20, w: 100, h: 40 } },
        notes: [{ note, noteHeadBounds: { x: 12, y: 30, w: 7, h: 6 } }],
      };
      api.boundsLookup = { findBeats: vi.fn(() => [tab, notation]) };

      expect(player.noteRects(note)).toEqual([
        { rect: { x: 12, y: 120, w: 6, h: 8 }, staff: "tab" },
        { rect: { x: 12, y: 30, w: 7, h: 6 }, staff: "score" },
      ]);
      // Six lines over 50px: 10px apart; line 1 is the bottom one, the band is centred on it.
      expect(player.stringLineRect(beat, 1, 6)).toEqual({ x: 10, y: 145, w: 20, h: 11 });
      expect(player.stringLineRect(beat, 6, 6)).toEqual({ x: 10, y: 95, w: 20, h: 11 });
      // Out of range: the whole tab staff of the beat.
      expect(player.stringLineRect(beat, 9, 6)).toEqual({ x: 10, y: 100, w: 20, h: 50 });
    });

    it("reports finished renders and keeps the loop highlighted in edit mode", async () => {
      const { player, api, callbacks } = await readySetup();
      player.setLoop({ start: 0, end: 1 });
      player.setEditing(true);
      api.highlightPlaybackRange.mockClear();

      api.postRenderFinished.trigger();

      expect(callbacks.onRendered).toHaveBeenCalledOnce();
      expect(api.highlightPlaybackRange).toHaveBeenCalledOnce();
    });

    it("clears the played notes on stop", async () => {
      const { player, callbacks } = await readySetup();
      player.stop();
      expect(callbacks.onActiveBeatsChange).toHaveBeenCalledWith([]);
    });
  });
});

describe("ScorePlayer: effects alphaTab leaves silent", () => {
  it("makes slap and pop audible in the MIDI before it is loaded", async () => {
    const { api, score } = await setup();
    const beat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!;
    beat.slap = true;
    const { file, lookup } = generateMidi(score);
    const before = noteOns(file).map((e) => e.noteVelocity);
    api.tickCache = lookup as never;

    api.midiLoad.trigger(file);

    const after = noteOns(file).map((e) => e.noteVelocity);
    expect(after).not.toEqual(before);
    expect(after.filter((v, i) => v !== before[i])).toHaveLength(1);
  });

  it("leaves the MIDI alone before alphaTab has a tick lookup", async () => {
    const { api, score } = await setup();
    score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!.slap = true;
    const { file } = generateMidi(score);
    const before = noteOns(file).map((e) => e.noteVelocity);
    api.tickCache = null;
    api.midiLoad.trigger(file);
    expect(noteOns(file).map((e) => e.noteVelocity)).toEqual(before);
  });
});

describe("ScorePlayer: cursor in sync with the sound", () => {
  const position = (api: FakeAlphaTabApi, currentTime: number) =>
    api.playerPositionChanged.trigger({
      currentTime,
      endTime: 12_000,
      originalTempo: 60,
      modifiedTempo: 60,
    });

  afterEach(() => {
    delete window.__smartBeatOutputLatencyMs;
    vi.useRealTimers();
  });

  it("delays alphaTab's scrolling by the latency while playing, not while paused", async () => {
    window.__smartBeatOutputLatencyMs = 150;
    const { api, setPlaying } = await readySetup();
    vi.useFakeTimers();

    api.uiFacade.scrollToY("view", 200, 0);
    expect(api.scrolls).toEqual([["view", 200, 0]]); // paused: at once

    setPlaying(true);
    api.uiFacade.scrollToY("view", 400, 0);
    vi.advanceTimersByTime(149);
    expect(api.scrolls).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(api.scrolls.at(-1)).toEqual(["view", 400, 0]);
  });

  it("does not let alphaTab move the view in edit mode while stopped, only while playing (#228)", async () => {
    const { player, api, setPlaying } = await readySetup();
    player.setEditing(true);

    // alphaTab scrolls to the playback cursor's bar after every render (an edit): ignored.
    api.uiFacade.scrollToX("view", 120, 300);
    api.uiFacade.scrollToY("view", 80, 300);
    expect(api.scrolls).toEqual([]);

    // Playing in edit mode: the view follows the music as before.
    setPlaying(true);
    api.uiFacade.scrollToX("view", 400, 300);
    expect(api.scrolls).toEqual([["view", 400, 300]]);

    // Outside edit mode nothing changes.
    setPlaying(false);
    player.setEditing(false);
    api.uiFacade.scrollToX("view", 500, 300);
    expect(api.scrolls.at(-1)).toEqual(["view", 500, 300]);
  });

  it("uses its own cursor handler, which delays the cursor by the latency", async () => {
    const { api } = await setup();
    expect(api.customCursorHandler).toBeDefined();
  });

  it("shows the position, bar and notes only once they are audible", async () => {
    window.__smartBeatOutputLatencyMs = 150;
    const { api, callbacks, setPlaying } = await readySetup();
    vi.useFakeTimers();
    setPlaying(true);

    position(api, 1_000);
    api.playedBeatChanged.trigger({ voice: { bar: { index: 2 } } });
    api.activeBeatsChanged.trigger({ activeBeats: [] });
    vi.advanceTimersByTime(149);
    expect(callbacks.onPositionChange).not.toHaveBeenCalled();
    expect(callbacks.onBarChange).not.toHaveBeenCalled();
    expect(callbacks.onActiveBeatsChange).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(callbacks.onPositionChange).toHaveBeenCalledWith(
      expect.objectContaining({ currentMs: 1_000 }),
    );
    expect(callbacks.onBarChange).toHaveBeenCalledWith(2);
    expect(callbacks.onActiveBeatsChange).toHaveBeenCalledWith([]);
  });

  it("does not delay anything while paused (clicks and seeks show at once)", async () => {
    window.__smartBeatOutputLatencyMs = 150;
    const { api, callbacks } = await readySetup();

    position(api, 500);
    api.playedBeatChanged.trigger({ voice: { bar: { index: 1 } } });

    expect(callbacks.onPositionChange).toHaveBeenCalledWith(
      expect.objectContaining({ currentMs: 500 }),
    );
    expect(callbacks.onBarChange).toHaveBeenCalledWith(1);
  });

  it("drops what is waiting when the user seeks or stops, so the cursor never jumps back", async () => {
    window.__smartBeatOutputLatencyMs = 150;
    const { api, player, callbacks, setPlaying } = await readySetup();
    vi.useFakeTimers();
    setPlaying(true);

    api.playedBeatChanged.trigger({ voice: { bar: { index: 3 } } }); // about to be heard
    player.seekToBar(1);
    vi.advanceTimersByTime(300);
    expect(callbacks.onBarChange.mock.calls).toEqual([[1]]);

    api.playedBeatChanged.trigger({ voice: { bar: { index: 2 } } });
    player.stop();
    vi.advanceTimersByTime(300);
    // Stop reports the first bar, and the bar 2 that was waiting is dropped.
    expect(callbacks.onBarChange.mock.calls).toEqual([[1], [0]]);
  });

  it("keeps showing what is still audible for a moment after a pause, in order", async () => {
    window.__smartBeatOutputLatencyMs = 100;
    const { api, callbacks, setPlaying } = await readySetup();
    vi.useFakeTimers();
    setPlaying(true);
    api.playedBeatChanged.trigger({ voice: { bar: { index: 1 } } });
    vi.advanceTimersByTime(40);
    api.playedBeatChanged.trigger({ voice: { bar: { index: 2 } } });

    vi.advanceTimersByTime(60);
    expect(callbacks.onBarChange.mock.calls).toEqual([[1]]);
    vi.advanceTimersByTime(40);
    expect(callbacks.onBarChange.mock.calls).toEqual([[1], [2]]);
  });

  it("follows the user's sync offset", async () => {
    const { storeSyncOffset } = await import("@/lib/score/sync");
    storeSyncOffset(80);
    const { api, callbacks, setPlaying } = await readySetup();
    vi.useFakeTimers();
    setPlaying(true);

    api.playedBeatChanged.trigger({ voice: { bar: { index: 2 } } });
    vi.advanceTimersByTime(79);
    expect(callbacks.onBarChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callbacks.onBarChange).toHaveBeenCalledWith(2);
    storeSyncOffset(0);
  });
});

describe("ScorePlayer: audio export", () => {
  it("renders the song with the mix to sound, chunk by chunk, with progress", async () => {
    const { player, api, mix } = await readySetup();
    api.exportChunks = [
      { samples: new Float32Array([0.1, 0.2]), currentTime: 1_000, endTime: 3_000 },
      { samples: new Float32Array([0.3, 0.4]), currentTime: 2_000, endTime: 3_000 },
      { samples: new Float32Array([0.5]), currentTime: 3_000, endTime: 3_000 },
    ];
    const progress = vi.fn();

    const audio = await player.renderAudio(progress);

    expect(Array.from(audio.samples)).toEqual([
      expect.closeTo(0.1),
      expect.closeTo(0.2),
      expect.closeTo(0.3),
      expect.closeTo(0.4),
      expect.closeTo(0.5),
    ]);
    expect(audio).toMatchObject({ sampleRate: 44_100, channels: 2 });
    expect(progress.mock.calls.map(([p]) => Math.round(p * 100))).toEqual([33, 67, 100, 100]);
    expect(api.exporterDestroyed).toHaveBeenCalledOnce();
    expect(api.exportOptions).toMatchObject({
      sampleRate: 44_100,
      masterVolume: mix.master,
      metronomeVolume: 0,
    });
  });

  it("uses the mixer: muted tracks and tracks not soloed are silent, the others keep their volume", async () => {
    const { player, api, mix } = await readySetup();
    player.setMix({
      ...mix,
      tracks: mix.tracks.map((t, i) => ({ ...t, mute: i === 0, solo: i === 1 || i === 2 })),
    });

    await player.renderAudio();

    const volumes = (api.exportOptions as { trackVolume: Map<number, number> }).trackVolume;
    expect(volumes.get(0)).toBe(0); // muted
    expect(volumes.get(1)).toBe(mix.tracks[1]!.volume);
    expect(volumes.get(2)).toBe(mix.tracks[2]!.volume);
    expect(volumes.get(3)).toBe(0); // not soloed
  });

  it("stops playing first, and says when the sounds are not loaded yet", async () => {
    const { player, api, setPlaying } = await readySetup();
    setPlaying(true);
    await player.renderAudio();
    expect(api.playPause).toHaveBeenCalled(); // paused

    const loading = await setup();
    await expect(loading.player.renderAudio()).rejects.toThrow("still loading");
  });

  it("releases the exporter when rendering fails", async () => {
    const { player, api } = await readySetup();
    api.exportAudio.mockResolvedValueOnce({
      render: vi.fn(() => Promise.reject(new Error("out of memory"))),
      destroy: api.exporterDestroyed,
    } as never);

    await expect(player.renderAudio()).rejects.toThrow("out of memory");
    expect(api.exporterDestroyed).toHaveBeenCalledOnce();
  });
});

describe("ScorePlayer.previewDrum", () => {
  it("plays one drum through the synthesizer once the sounds are loaded", async () => {
    const { player, api } = await readySetup();
    player.previewDrum(38);
    const file = api.player.playOneTimeMidiFile.mock.calls[0]![0] as midi.MidiFile;
    const on = file.events.find((e) => e instanceof midi.NoteOnEvent) as midi.NoteOnEvent;
    expect([on.channel, on.noteKey]).toEqual([9, 38]);
    player.previewDrum(91); // no sample for the rim shot: its stand-in
    const second = api.player.playOneTimeMidiFile.mock.calls[1]![0] as midi.MidiFile;
    expect((second.events[0] as midi.NoteOnEvent).noteKey).toBe(38);
  });

  it("stays silent while the sounds load", async () => {
    const { player, api } = await setup();
    player.previewDrum(38);
    expect(api.player.playOneTimeMidiFile).not.toHaveBeenCalled();
  });
});

describe("ScorePlayer.showForPrint", () => {
  it("draws the chosen tracks in page layout at the print size, then restores the view", async () => {
    const { player, api, score } = await readySetup({ layout: "horizontal" });
    api.settings.display.scale = 1.5;
    const restore = player.showForPrint([0, 2], 0.8);
    expect(api.settings.display.scale).toBe(0.8);
    expect(api.settings.display.layoutMode).toBe(LayoutMode.Page);
    expect(api.renderTracks).toHaveBeenLastCalledWith([score.tracks[0], score.tracks[2]]);
    restore();
    expect(api.settings.display.scale).toBe(1.5);
    expect(api.settings.display.layoutMode).toBe(LayoutMode.Horizontal);
    expect(api.renderTracks).toHaveBeenLastCalledWith([score.tracks[0]]);
  });
});

describe("ScorePlayer.setTheme (#83)", () => {
  const hex = (c: { r: number; g: number; b: number }) =>
    `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

  it("draws the score in the dark colours, and quietly re-renders", async () => {
    const { player, api } = await readySetup();
    const resources = api.settings.display.resources;
    expect(hex(resources.mainGlyphColor)).toBe("#000000");
    api.render.mockClear();
    player.setTheme("dark");
    expect(hex(resources.mainGlyphColor)).toBe("#ececee");
    expect(hex(resources.barNumberColor)).toBe("#ff8a80");
    expect(api.updateSettings).toHaveBeenCalled();
    expect(api.render).toHaveBeenCalledTimes(1);
    // The same theme again draws nothing.
    player.setTheme("dark");
    expect(api.render).toHaveBeenCalledTimes(1);
  });

  it("prints in the light colours and goes back to dark afterwards", async () => {
    const { player, api } = await readySetup();
    player.setTheme("dark");
    const restore = player.showForPrint([0], 1);
    expect(hex(api.settings.display.resources.mainGlyphColor)).toBe("#000000");
    restore();
    expect(hex(api.settings.display.resources.mainGlyphColor)).toBe("#ececee");
  });
});

describe("ScorePlayer: Practice together (#158)", () => {
  const position = (api: FakeAlphaTabApi, currentTime: number) =>
    api.playerPositionChanged.trigger({
      currentTime,
      endTime: 12_000,
      originalTempo: 60,
      modifiedTempo: 60,
    });

  afterEach(() => {
    delete window.__smartBeatOutputLatencyMs;
    vi.useRealTimers();
  });

  it("reads the position in ticks and whether it plays", async () => {
    const { player, api, setPlaying } = await readySetup();
    api.tickPosition = 1234;
    expect(player.getTick()).toBe(1234);
    expect(player.isPlaying()).toBe(false);
    player.playPause();
    expect(player.isPlaying()).toBe(true);
    setPlaying(true);
    expect(player.isPlaying()).toBe(true);
  });

  it("knows where a bar starts", async () => {
    const { player } = await readySetup();
    expect(player.barStartTick(0)).toBe(0);
    expect(player.barStartTick(3)).toBe(3 * 3840);
    expect(player.barStartTick(9999)).toBe(0);
  });

  it("moves to a tick, shows its bar, and does not stop playback", async () => {
    const { player, api, callbacks, setPlaying } = await readySetup();
    setPlaying(true);
    player.seekToTick(2 * 3840 + 480);
    expect(api.tickPosition).toBe(2 * 3840 + 480);
    expect(callbacks.onBarChange).toHaveBeenLastCalledWith(2);
    expect(player.isPlaying()).toBe(true);
    expect(api.pause).not.toHaveBeenCalled();

    player.seekToTick(0);
    expect(api.tickPosition).toBe(0);
    expect(callbacks.onBarChange).toHaveBeenLastCalledWith(0);
  });

  it("sets the speed as chosen, with no correction on top (Practice together never nudges)", async () => {
    const { player, api } = await readySetup();
    player.setSpeed(80);
    expect(api.playbackSpeed).toBeCloseTo(0.8);
    expect("nudgeSpeed" in player).toBe(false);
  });

  it("says whether the song is loaded, so a start would play", async () => {
    const { player, becomeReady } = await setup();
    expect(player.isReady()).toBe(false);
    becomeReady();
    expect(player.isReady()).toBe(true);
  });

  describe("a shared start after an edit", () => {
    const edited = async () => {
      const setup = await readySetup();
      vi.useFakeTimers();
      setup.player.refresh({
        trackIndex: 0,
        view: { notation: "score-tab", rhythm: false },
        mix: setup.mix,
      });
      return setup;
    };

    it("is not ready while the MIDI of an edit is still being loaded", async () => {
      const { player, api, becomeReady } = await edited();
      vi.advanceTimersByTime(300);
      expect(api.loadMidiForScore).toHaveBeenCalledOnce();
      expect(player.isReady()).toBe(false);
      becomeReady();
      expect(player.isReady()).toBe(true);
    });

    it("makes the waiting MIDI before the start, not inside it", async () => {
      const { player, api, becomeReady } = await edited();
      // The edit is a moment old: the MIDI has not been made yet.
      expect(api.loadMidiForScore).not.toHaveBeenCalled();
      const prepared = player.prepareStart();
      expect(api.loadMidiForScore).toHaveBeenCalledOnce();
      let done = false;
      void prepared.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(100);
      expect(done).toBe(false);
      becomeReady();
      await vi.advanceTimersByTimeAsync(50);
      expect(await prepared).toBe(true);
    });

    it("gives up when the MIDI never loads, instead of waiting for ever", async () => {
      const { player } = await edited();
      const prepared = player.prepareStart(500);
      await vi.advanceTimersByTimeAsync(600);
      expect(await prepared).toBe(false);
    });

    it("is ready at once when nothing was edited", async () => {
      const { player, api } = await readySetup();
      vi.useFakeTimers();
      const prepared = player.prepareStart();
      await vi.advanceTimersByTimeAsync(0);
      expect(await prepared).toBe(true);
      expect(api.loadMidiForScore).not.toHaveBeenCalled();
    });
  });

  describe("the seek lock of a session", () => {
    it("lets a click move the cursor while stopped, and not while the song plays", async () => {
      const { player, api, setPlaying } = await readySetup();
      player.setSeekLock(true);
      expect(api.settings.player.enableUserInteraction).toBe(true);
      setPlaying(true);
      expect(api.settings.player.enableUserInteraction).toBe(false);
      setPlaying(false);
      expect(api.settings.player.enableUserInteraction).toBe(true);
      player.setSeekLock(false);
      setPlaying(true);
      expect(api.settings.player.enableUserInteraction).toBe(true);
    });

    it("locks as soon as Play is pressed, also during the count-in", async () => {
      const { player, api } = await readySetup();
      player.setSeekLock(true);
      player.playPause();
      expect(api.settings.player.enableUserInteraction).toBe(false);
      player.playPause();
      expect(api.settings.player.enableUserInteraction).toBe(true);
    });

    it("ignores a click on a beat while playing, and says so; edit mode still selects", async () => {
      const { player, api, score, callbacks, setPlaying } = await readySetup();
      const beat = score.tracks[0]!.staves[0]!.bars[1]!.voices[0]!.beats[2]!;
      player.setSeekLock(true);
      player.setEditing(true);
      setPlaying(true);
      api.beatMouseDown.trigger(beat);
      await Promise.resolve();
      expect(api.tickPosition).toBe(0);
      expect(callbacks.onSeekBlocked).toHaveBeenCalledOnce();
      expect(callbacks.onBeatClick).toHaveBeenCalled();
      expect(api.settings.player.enableUserInteraction).toBe(false);

      setPlaying(false);
      api.beatMouseDown.trigger(beat);
      expect(api.tickPosition).toBe(3840 + 2 * 960);
      expect(callbacks.onSeekBlocked).toHaveBeenCalledOnce();
    });

    it("keeps edit mode's own handling when the lock goes", async () => {
      const { player, api, setPlaying } = await readySetup();
      player.setEditing(true);
      player.setSeekLock(true);
      setPlaying(false);
      player.setSeekLock(false);
      expect(api.settings.player.enableUserInteraction).toBe(false);
    });
  });

  it("gets the sound ready for a start nobody clicked", async () => {
    const { primeClickAudio } = await import("@/lib/audio/count-in-clicks");
    const { player } = await readySetup();
    await player.warmUpAudio();
    expect(primeClickAudio).toHaveBeenCalled();
  });

  it("has no heard position before anything played", async () => {
    const { player } = await readySetup();
    expect(player.heardTimeMs()).toBeNull();
  });

  it("holds the heard position while paused and moves it on while playing, at the speed", async () => {
    const { player, api, setPlaying } = await readySetup();
    vi.useFakeTimers();
    position(api, 1_000);
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(100);
    expect(player.heardTimeMs()).toBe(1_000); // paused: stays

    setPlaying(true);
    position(api, 2_000);
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(100);
    expect(player.heardTimeMs()).toBeCloseTo(2_100, 0);
    api.playbackSpeed = 0.5;
    expect(player.heardTimeMs()).toBeCloseTo(2_050, 0);
  });

  it("reports the output latency in milliseconds", async () => {
    window.__smartBeatOutputLatencyMs = 150;
    const { player } = await readySetup();
    expect(player.outputLatencyMs()).toBe(150);
  });
});
