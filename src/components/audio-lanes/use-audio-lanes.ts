import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  applyAudioOps,
  applyMixChanges,
  diffAudio,
  mixChanges,
  receiveAudioOps,
  snapshotOps,
  type AudioOp,
  type MixChange,
  type LaneBridge,
  type LaneSharing,
} from "@/lib/audio-lanes/collab";
import {
  freshGroups,
  groupClips,
  groupLeaders,
  moveClipGroup,
  pruneGroups,
  regroupCopies,
  ungroupClips,
  withGroup,
} from "@/lib/audio-lanes/clip-groups";
import {
  addClip,
  addLane,
  addSource,
  duplicateClips,
  findClip,
  glueClips,
  pasteClips,
  removeClips,
  splitClip,
  updateLane,
} from "@/lib/audio-lanes/edits";
import {
  MAX_LANES,
  activeTake,
  lanesOf,
  clipEndMs,
  newClip,
  newLane,
  newMidiClip,
  newMidiLane,
} from "@/lib/audio-lanes/model";
import {
  clipLaneIds,
  insertSpaceAtRange,
  normalizeRange,
  removeRangeClosingGap,
  splitAtRangeEdges,
  trimToRange,
  type TimeRange,
} from "@/lib/audio-lanes/range-edits";
import { changesLanes } from "@/lib/audio-lanes/saved-lanes";
import { snapMs, type SongGrid } from "@/lib/audio-lanes/sync";
import { trimToLine } from "@/lib/audio-lanes/trim-line";
import { errorText } from "@/lib/errors";
import type { MixerAction } from "@/lib/score/mixer";
import {
  AUDIO_EXTENSIONS,
  audioZeroCrossing,
  isCommandError,
  loadAudioSource,
  pickAudioFile,
  type AudioClip,
  type AudioLane,
  type AudioLanesSettings,
  type AudioSource,
  type LaneInstrument,
  type MixerSettings,
  type SourceInfo,
  type SourceLocation,
} from "@/lib/tauri";

/** How many lane edits undo remembers. */
const HISTORY = 100;

/** Snap for moving and trimming clips. */
export type SnapMode = "bar" | "beat" | "off";

/** Opens an audio file: decodes it and returns its description (waveform peaks included). */
export type SourceLoader = (location: SourceLocation) => Promise<SourceInfo>;

export interface AudioLanesOptions {
  mix: MixerSettings;
  changeMix: (action: MixerAction) => void;
  /**
   * Opens a file (default: the file-level command, which needs no audio engine). The workspace
   * passes the native engine's loader while it runs, so the engine also learns where the file
   * came from.
   */
  loadSource?: SourceLoader;
  /**
   * Bumped when a new native engine is made, so files load again into it (null: no native
   * engine, files are loaded once).
   */
  epoch?: number | null;
  /** The song file, for files embedded in it (`.gp` only). */
  songPath: string | null;
  grid: SongGrid;
  /** The user moved the edit cursor (a click in a lane): the score can follow it there. */
  onCursorMove?: (ms: number) => void;
  /**
   * Where the position line is now, on the audio timeline (the playhead while playing): Split and
   * Paste act there. Without it they act at the edit cursor.
   */
  positionMs?: () => number | null;
  /** The time selection changed (null: cleared): the score loops the bars it covers. */
  onTimeRangeChange?: (range: TimeRange | null) => void;
  /** A Practice together session shares the lanes (missing: no session). */
  sharing?: LaneSharing;
  /**
   * The lanes changed since they were last saved (#280): called right away with every edit of
   * this player's (and, for the host, with the other players' edits), so a Close or Quit right
   * after it asks first.
   */
  onEdited?: () => void;
  /** An edit of this player's added audio: a lane or a file (an import, a recording, stems). */
  onAudioAdded?: () => void;
}

/** What takes back (or does again) one edit of this player's in a session. */
interface Patch {
  ops: AudioOp[];
  mix: MixChange[];
}

/** The patch that turns `from` into `to`: the shared operations and the changes of the own mix. */
const patchBetween = (from: AudioLanesSettings, to: AudioLanesSettings): Patch => ({
  ops: diffAudio(from, to),
  mix: mixChanges(from, to),
});
const isEmptyPatch = (patch: Patch) => patch.ops.length === 0 && patch.mix.length === 0;
/** How many deleted lanes are remembered for undo. */
const GHOSTS = 64;

/** How long changes are gathered before they are sent to the other players. */
const SHARE_DELAY_MS = 80;
/** Nothing is shared and nothing is waited for. */
const NO_FILES: ReadonlySet<string> = new Set();

/** What {@link useAudioLanes} assumes when the host says nothing: no notice is shown. */

/** Whether `after` has a lane or an audio file that `before` did not have (#280). */
export function addsAudio(
  before: Pick<AudioLanesSettings, "lanes" | "sources">,
  after: Pick<AudioLanesSettings, "lanes" | "sources">,
): boolean {
  const lanes = new Set(before.lanes.map((l) => l.id));
  const sources = new Set(before.sources.map((s) => s.id));
  return after.lanes.some((l) => !lanes.has(l.id)) || after.sources.some((s) => !sources.has(s.id));
}

/** The fraction of the file name after the last dot, lower case. */
const extensionOf = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Where a source's bytes can be read from, in order of preference. An embedded file that is not
 * in the song file yet (a recorded take, a stem put on a lane: nothing is saved until the song
 * is) is last asked of the loaded copy, so its waveform shows right away.
 */
export function sourceLocations(source: AudioSource, songPath: string | null): SourceLocation[] {
  const locations: SourceLocation[] = [];
  if (source.path) locations.push({ type: "file", path: source.path });
  if (source.embedded && songPath?.toLowerCase().endsWith(".gp")) {
    locations.push({ type: "embedded", scorePath: songPath, entry: `${source.id}.${source.ext}` });
    if (source.legacyEntry)
      locations.push({ type: "embedded", scorePath: songPath, entry: source.legacyEntry });
  }
  if (source.embedded) locations.push({ type: "pool", id: source.id, name: source.name });
  return locations;
}

/** Every reference to source `from` (the source and the takes that play it) pointed at `to`. */
export function renameSource(
  audio: AudioLanesSettings,
  from: string,
  to: SourceInfo,
): AudioLanesSettings {
  const exists = audio.sources.some((s) => s.id === to.id);
  return {
    ...audio,
    sources: exists
      ? audio.sources.filter((s) => s.id !== from)
      : audio.sources.map((s) =>
          s.id === from ? { ...s, id: to.id, ext: to.ext, legacyEntry: undefined } : s,
        ),
    lanes: audio.lanes.map((l) => ({
      ...l,
      clips: l.clips.map((c) => ({
        ...c,
        takes: c.takes.map((t) => (t.sourceId === from ? { ...t, sourceId: to.id } : t)),
        // An old track's clip was as long as any file could be: now its real length is known.
        lengthMs:
          c.takes[c.take]?.sourceId === from
            ? Math.min(c.lengthMs, to.durationMs - activeTake(c).offsetMs)
            : c.lengthMs,
      })),
    })),
  };
}

/**
 * The song's audio lanes as the UI works on them: the settings in the mix, the files loaded into
 * the engine (with their waveform peaks), undo history, the selection, the edit cursor and the
 * clip commands.
 */
export function useAudioLanes(options: AudioLanesOptions) {
  const {
    mix,
    changeMix,
    loadSource = loadAudioSource,
    epoch = null,
    songPath,
    grid,
    onCursorMove,
    positionMs,
    onTimeRangeChange,
    sharing,
    onEdited,
    onAudioAdded,
  } = options;
  const audio = useMemo(() => lanesOf(mix), [mix.audio, mix.audioTrack]); // eslint-disable-line react-hooks/exhaustive-deps
  const audioRef = useRef(audio);
  useEffect(() => {
    audioRef.current = audio;
  }, [audio]);

  const [infos, setInfos] = useState<ReadonlyMap<string, SourceInfo>>(new Map());
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [editCursorMs, followPosition] = useState(0);
  const cursorMoved = useRef(onCursorMove);
  useEffect(() => {
    cursorMoved.current = onCursorMove;
  }, [onCursorMove]);
  /** Puts the edit cursor (the position line) at a point the user chose. */
  const setEditCursorMs = useCallback((ms: number) => {
    followPosition(ms);
    cursorMoved.current?.(ms);
  }, []);
  const [snap, setSnap] = useState<SnapMode>("beat");
  const [timeRange, keepTimeRange] = useState<TimeRange | null>(null);
  /** The lanes time-selection edits act on (null or empty: every lane). */
  const [rangeLanes, setRangeLanes] = useState<readonly string[] | null>(null);
  const rangeChanged = useRef(onTimeRangeChange);
  useEffect(() => {
    rangeChanged.current = onTimeRangeChange;
  }, [onTimeRangeChange]);
  const timeRangeNow = useRef<TimeRange | null>(null);
  /** Sets the time selection (null clears it); a click-short range clears it too. */
  const setTimeRange = useCallback((range: TimeRange | null) => {
    const next = normalizeRange(range);
    // Clearing nothing is not a change: the score keeps a loop it set itself.
    if (!next && !timeRangeNow.current) return;
    timeRangeNow.current = next;
    keepTimeRange(next);
    rangeChanged.current?.(next);
  }, []);
  const history = useRef<{ past: AudioLanesSettings[]; future: AudioLanesSettings[] }>({
    past: [],
    future: [],
  });
  /** How many undo and redo steps there are (state, so the buttons follow). */
  const [steps, setSteps] = useState({ undo: 0, redo: 0 });
  const remember = (next: { past: AudioLanesSettings[]; future: AudioLanesSettings[] }) => {
    history.current = next;
    setSteps({ undo: next.past.length, redo: next.future.length });
  };
  const [lastEditAt, setLastEditAt] = useState(0);
  const clipboard = useRef<AudioClip[]>([]);
  /** How many clips are on the clipboard (state, so Paste can tell whether it has anything). */
  const [clipboardSize, setClipboardSize] = useState(0);
  const position = useRef(positionMs);
  useEffect(() => {
    position.current = positionMs;
  }, [positionMs]);
  /** The epoch each source was loaded in (or is being loaded in), by source id. */
  const loadedIn = useRef(new Map<string, number | null>());

  // ----- unsaved changes (#280) ----------------------------------------------------------------
  /**
   * The lanes changed since the song was opened or last saved. Only Save clears it: undo does
   * not, so a score undo never makes lane changes look saved.
   */
  const [edited, setEdited] = useState(false);
  const editedNow = useRef(false);
  const edits = useRef({ onEdited, onAudioAdded });
  useEffect(() => {
    edits.current = { onEdited, onAudioAdded };
  });
  /**
   * Notes a change of the lanes from `before` to `after`. A lane's volume, pan, mute or solo is
   * no unsaved change (they keep saving themselves, as the mixer does). `own`: this player's edit,
   * which turns Edit Mode on when it adds audio.
   */
  const noteEdit = useCallback(
    (before: AudioLanesSettings, after: AudioLanesSettings, own = true) => {
      if (!changesLanes(before, after)) return;
      editedNow.current = true;
      setEdited(true);
      edits.current.onEdited?.();
      if (own && addsAudio(before, after)) edits.current.onAudioAdded?.();
    },
    [],
  );
  /** The song was saved, with the lanes as they are now. */
  const markSaved = useCallback(() => {
    editedNow.current = false;
    setEdited(false);
  }, []);
  const isEdited = useCallback(() => editedNow.current, []);
  /** This player hosts the session: the other players' edits are changes of its song. */
  const hosting = useRef(false);

  // ----- sharing with a Practice together session ---------------------------------------------
  const sharingRef = useRef(sharing);
  useEffect(() => {
    sharingRef.current = sharing;
  });
  /**
   * The shared parts as the other players last had them (null: not in a session). What this
   * player changed since is what {@link flushShared} sends.
   */
  const baseline = useRef<AudioLanesSettings | null>(null);
  const shareTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /**
   * In a session undo takes back this player's own edits as patches, not whole states: the shared
   * operations that undo it, and the changes of this player's own mix (which no operation carries).
   */
  const patches = useRef<{ past: Patch[]; future: Patch[] }>({ past: [], future: [] });
  /**
   * Lanes that are gone, as they were (their own mix included): undoing a delete brings a lane
   * back as it was, not with the defaults a lane another player added starts with.
   */
  const ghosts = useRef(new Map<string, AudioLane>());
  const seenLanes = useRef(new Map<string, AudioLane>());
  /** A drag that is going on in a session: the state it started from (its patch is made at its end). */
  const gesture = useRef<AudioLanesSettings | null>(null);
  const inSession = useCallback(() => baseline.current !== null, []);
  const rememberPatches = useCallback((next: { past: Patch[]; future: Patch[] }) => {
    patches.current = next;
    setSteps({ undo: next.past.length, redo: next.future.length });
  }, []);
  /** The drag is over (the next edit, undo or redo says so): it becomes one undo step. */
  const finishGesture = useCallback(() => {
    const from = gesture.current;
    gesture.current = null;
    if (!from || !inSession()) return;
    const inverse = patchBetween(audioRef.current, from);
    if (isEmptyPatch(inverse)) return;
    rememberPatches({ past: [...patches.current.past, inverse].slice(-HISTORY), future: [] });
  }, [inSession, rememberPatches]);
  const flushShared = useCallback(() => {
    shareTimer.current = undefined;
    const base = baseline.current;
    const s = sharingRef.current;
    if (!base || !s?.active) return;
    const current = audioRef.current;
    const ops = diffAudio(base, current);
    if (ops.length === 0) return;
    // The baseline moves only when the batch went: one that could not (this player may not send
    // just now) is made again from the same baseline with the next change, so nothing is lost.
    if (s.send(ops)) baseline.current = current;
  }, []);
  const commit = useCallback(
    (next: AudioLanesSettings) =>
      changeMix({ type: "audio", value: next.lanes.length ? next : null }),
    [changeMix],
  );

  // Remembers each lane as it was when it goes, for the undo of a delete.
  useEffect(() => {
    const now = new Map(audio.lanes.map((l) => [l.id, l]));
    for (const [id, lane] of seenLanes.current) if (!now.has(id)) ghosts.current.set(id, lane);
    for (const id of now.keys()) ghosts.current.delete(id);
    for (const id of [...ghosts.current.keys()].slice(0, -GHOSTS)) ghosts.current.delete(id);
    seenLanes.current = now;
  }, [audio]);

  // Changes that could not be sent (this player could not send then) go when it can.
  const sharingActive = sharing?.active ?? false;
  useEffect(() => {
    const base = baseline.current;
    if (!sharingActive || !base || shareTimer.current !== undefined) return;
    if (diffAudio(base, audioRef.current).length === 0) return;
    shareTimer.current = setTimeout(flushShared, SHARE_DELAY_MS);
  }, [sharingActive, flushShared]);

  // Every change of the lanes, from whatever edit, goes to the other players a moment later.
  useEffect(() => {
    if (!baseline.current || shareTimer.current !== undefined) return;
    if (diffAudio(baseline.current, audio).length === 0) return;
    shareTimer.current = setTimeout(flushShared, SHARE_DELAY_MS);
  }, [audio, flushShared]);

  /** Whether the session refuses this player's edit now (it says why). */
  const blocked = useCallback(
    () => (inSession() && sharingRef.current?.blocked()) || false,
    [inSession],
  );

  /** Applies an edit and remembers the state before it for undo. */
  const apply = useCallback(
    (edit: (audio: AudioLanesSettings) => AudioLanesSettings) => {
      const before = audioRef.current;
      if (blocked()) return;
      const edited = edit(before);
      if (edited === before) return;
      // A clip group left with one clip (after a delete, glue or lane removal) goes.
      const next = pruneGroups(edited);
      if (inSession()) {
        finishGesture();
        // An edit of this player's own mix only (a lane's volume, say) is a step too: Undo takes
        // back the last thing this player did, not an older shared edit.
        const inverse = patchBetween(next, before);
        if (!isEmptyPatch(inverse)) {
          rememberPatches({ past: [...patches.current.past, inverse].slice(-HISTORY), future: [] });
        }
      } else {
        remember({ past: [...history.current.past, before].slice(-HISTORY), future: [] });
      }
      setLastEditAt(Date.now());
      audioRef.current = next;
      commit(next);
      noteEdit(before, next);
    },
    [blocked, commit, finishGesture, inSession, noteEdit, rememberPatches],
  );

  /** Starts a drag that changes the lanes many times: undo takes it back in one step. */
  const beginGesture = useCallback(() => {
    if (blocked()) return;
    if (inSession()) {
      finishGesture();
      gesture.current = audioRef.current;
    } else {
      remember({
        past: [...history.current.past, audioRef.current].slice(-HISTORY),
        future: [],
      });
    }
    setLastEditAt(Date.now());
  }, [blocked, finishGesture, inSession]);

  /** An edit inside a gesture (no undo step of its own). */
  const applyQuiet = useCallback(
    (edit: (audio: AudioLanesSettings) => AudioLanesSettings) => {
      if (blocked()) return;
      const before = audioRef.current;
      const next = edit(before);
      if (next === before) return;
      audioRef.current = next;
      commit(next);
      noteEdit(before, next);
    },
    [blocked, commit, noteEdit],
  );

  /**
   * Takes back (or does again) this player's last edit in a session, as a patch on what the lanes
   * are now: the other players' edits since stay.
   */
  const stepPatches = useCallback(
    (from: "past" | "future") => {
      finishGesture();
      const stack = patches.current[from];
      const patch = stack[stack.length - 1];
      if (!patch) return false;
      const current = audioRef.current;
      const target = applyMixChanges(applyAudioOps(current, patch.ops, ghosts.current), patch.mix);
      const opposite = patchBetween(target, current);
      const other = from === "past" ? "future" : "past";
      rememberPatches({
        [from]: stack.slice(0, -1),
        [other]: [...patches.current[other], opposite].slice(-HISTORY),
      } as { past: Patch[]; future: Patch[] });
      audioRef.current = target;
      commit(target);
      setLastEditAt(Date.now());
      noteEdit(current, target, false);
      return true;
    },
    [commit, finishGesture, noteEdit, rememberPatches],
  );

  const undo = useCallback(() => {
    if (blocked()) return false;
    if (inSession()) return stepPatches("past");
    const { past, future } = history.current;
    const previous = past[past.length - 1];
    if (!previous) return false;
    const current = audioRef.current;
    remember({ past: past.slice(0, -1), future: [current, ...future] });
    audioRef.current = previous;
    commit(previous);
    setLastEditAt(Date.now());
    noteEdit(current, previous, false);
    return true;
  }, [blocked, commit, inSession, noteEdit, stepPatches]);

  const redo = useCallback(() => {
    if (blocked()) return false;
    if (inSession()) return stepPatches("future");
    const { past, future } = history.current;
    const next = future[0];
    if (!next) return false;
    const current = audioRef.current;
    remember({ past: [...past, current], future: future.slice(1) });
    audioRef.current = next;
    commit(next);
    setLastEditAt(Date.now());
    noteEdit(current, next, false);
    return true;
  }, [blocked, commit, inSession, noteEdit, stepPatches]);

  // The session's end of the lanes: what it needs to read and to apply. The bridge is handed over
  // once (the session starts it when it gets it): `commit` changes with every render, so it is read
  // through a ref, or every render would start the session over and forget what was not sent.
  const commitRef = useRef(commit);
  const noteEditRef = useRef(noteEdit);
  useEffect(() => {
    commitRef.current = commit;
    noteEditRef.current = noteEdit;
  });
  useEffect(() => {
    const bridge: LaneBridge = {
      snapshot: () => snapshotOps(audioRef.current),
      apply: (ops, own) => {
        const base = baseline.current;
        // The echo of this player's own edit, while newer changes are not sent yet: the host's
        // order is taken, and the changes not sent are put back on top (they go out next, so
        // after it). Skipping the echo instead would leave this player with another player's
        // value that the host's order has already replaced; applying it alone would jump a
        // drag back.
        const unsent = own && base ? diffAudio(base, audioRef.current) : [];
        const received = receiveAudioOps(audioRef.current, ops);
        if (!received) return false;
        const next = unsent.length > 0 ? applyAudioOps(received, unsent, ghosts.current) : received;
        baseline.current = base ? (receiveAudioOps(base, ops) ?? received) : received;
        const previous = audioRef.current;
        audioRef.current = next;
        commitRef.current(next);
        // Another player's edit changes the host's song; a guest's copy is the host's (#280).
        if (!own && hosting.current) noteEditRef.current(previous, next, false);
        // The files these lanes play are asked for at once, before anything tries to open them.
        sharingRef.current?.sourcesChanged?.(next.sources);
        return true;
      },
      begin: (host) => {
        hosting.current = host;
        baseline.current = host ? audioRef.current : null;
        // A guest is "in" the session once it has the host's lanes: until then it only receives.
        if (!host) baseline.current = null;
        remember({ past: [], future: [] });
        patches.current = { past: [], future: [] };
        gesture.current = null;
      },
      end: () => {
        hosting.current = false;
        clearTimeout(shareTimer.current);
        shareTimer.current = undefined;
        baseline.current = null;
        patches.current = { past: [], future: [] };
        gesture.current = null;
        remember({ past: [], future: [] });
      },
    };
    const attach = sharing?.attach;
    attach?.(bridge);
    return () => attach?.(null);
  }, [sharing?.attach]);

  // Loads every file the lanes play when the song opens or a file is added. Decoding needs no
  // audio engine; a new native engine gets the files again (it must know where they came from).
  const waiting = sharing?.waiting ?? NO_FILES;
  useEffect(() => {
    for (const source of audio.sources) {
      // A file another player is still sending is opened when it has arrived.
      if (waiting.has(source.id)) continue;
      const loaded = loadedIn.current;
      if (loaded.has(source.id) && (epoch === null || loaded.get(source.id) === epoch)) continue;
      loaded.set(source.id, epoch);
      void (async () => {
        let lastError: unknown = new Error(`“${source.name}” has no file to load.`);
        for (const location of sourceLocations(source, songPath)) {
          try {
            const info = await loadSource(location);
            loaded.set(info.id, epoch);
            setInfos((m) => new Map(m).set(info.id, info).set(source.id, info));
            setMissing((m) => {
              const next = new Set(m);
              next.delete(source.id);
              return next;
            });
            // An old audio track's file gets its content id once it is read.
            if (info.id !== source.id) commit(renameSource(audioRef.current, source.id, info));
            return;
          } catch (error) {
            // The loaded copy is the last resort: its "not loaded" is not what the user needs to read.
            if (location.type !== "pool") lastError = error;
            if (!isCommandError(error) || error.kind !== "not-found") break;
          }
        }
        setMissing((m) => new Set(m).add(source.id));
        toast.error(`Couldn't open the audio file “${source.name}”`, {
          description: errorText(lastError),
        });
      })();
    }
  }, [audio.sources, epoch, loadSource, songPath, commit, waiting]);

  const snapTo = useCallback(
    (ms: number) =>
      snap === "off" ? Math.max(0, ms) : Math.max(0, snapMs(audioRef.current, grid, ms, snap)),
    [grid, snap],
  );

  /**
   * Opens audio files as clips: on `laneId` from `atMs` (one after another), or each on a new lane
   * when no lane is given. Files are embedded in the song by default.
   */
  const importFiles = useCallback(
    async (paths: readonly string[], laneId?: string, atMs?: number) => {
      let at = snapTo(atMs ?? editCursorMs);
      for (const path of paths) {
        const name = baseName(path);
        if (!(AUDIO_EXTENSIONS as readonly string[]).includes(extensionOf(name))) {
          toast.error(`“${name}” is not an audio file Smart Beat opens`, {
            description: "Use an mp3, m4a, wav, flac, ogg or aiff file.",
          });
          continue;
        }
        let info: SourceInfo;
        try {
          info = await loadSource({ type: "file", path });
        } catch (error) {
          toast.error(`Couldn't open “${name}”`, { description: errorText(error) });
          continue;
        }
        loadedIn.current.set(info.id, epoch);
        setInfos((m) => new Map(m).set(info.id, info));
        const source: AudioSource = { id: info.id, name, ext: info.ext, path, embedded: true };
        const clip = newClip(info.id, name, at, info.durationMs);
        const startAt = at;
        apply((a) => {
          if (!laneId && a.lanes.length >= MAX_LANES) {
            toast.error(`A song can have ${MAX_LANES} audio lanes`);
            return a;
          }
          const withSource = addSource(a, source);
          if (laneId) return addClip(withSource, laneId, { ...clip, startMs: startAt });
          const lane = newLane(name.replace(/\.[^.]+$/, ""));
          return addClip(addLane(withSource, lane), lane.id, clip);
        });
        if (laneId) at = startAt + info.durationMs;
      }
    },
    [apply, editCursorMs, epoch, loadSource, snapTo],
  );
  /** Shows the file chooser and opens the chosen file (on `laneId` at `atMs`, else a new lane). */
  const chooseFile = useCallback(
    async (laneId?: string, atMs?: number) => {
      let file: string | null;
      try {
        file = await pickAudioFile();
      } catch (error) {
        toast.error("Couldn't show the Open dialog", { description: errorText(error) });
        return;
      }
      if (file) await importFiles([file], laneId, atMs);
    },
    [importFiles],
  );
  /** Where Split and Paste act: the position line (the playhead while playing). */
  const lineMs = useCallback(() => position.current?.() ?? editCursorMs, [editCursorMs]);

  /**
   * Splits clips at a point (default: the position line), on a zero crossing: `ids`, else the
   * selected clips, else every clip under the line.
   */
  const splitAt = useCallback(
    async (ids: readonly string[], at: number) => {
      const a = audioRef.current;
      const targets = a.lanes
        .flatMap((l) => l.clips)
        .filter(
          (c) => (ids.length === 0 || ids.includes(c.id)) && c.startMs < at && clipEndMs(c) > at,
        );
      const cuts = await Promise.all(
        targets.map(async (c) => {
          const take = activeTake(c);
          // The file position under the cursor is simple to map back only for a plain clip; a
          // reversed or stretched one is cut where the cursor is (its cut still gets a fade).
          if (c.reversed || c.stretch.length) return { id: c.id, at };
          const sourceMs = take.offsetMs + (at - c.startMs) * c.playrate;
          const crossing = await audioZeroCrossing(take.sourceId, sourceMs).catch(() => sourceMs);
          return { id: c.id, at: c.startMs + (crossing - take.offsetMs) / c.playrate };
        }),
      );
      apply((current) => cuts.reduce((next, cut) => splitClip(next, cut.id, cut.at), current));
    },
    [apply],
  );

  const commands = useMemo(() => {
    // Each command acts on the clips given, else on the selection; grouped clips with their group.
    const copy = (ids: readonly string[] = selection) => {
      const all = withGroup(audioRef.current, ids);
      clipboard.current = audioRef.current.lanes.flatMap((l) =>
        l.clips.filter((c) => all.includes(c.id)),
      );
      setClipboardSize(clipboard.current.length);
    };
    const remove = (ids: readonly string[] = selection) => {
      const all = withGroup(audioRef.current, ids);
      apply((a) => removeClips(a, all));
      setSelection((s) => s.filter((id) => !all.includes(id)));
    };
    /** The lanes a time-selection edit acts on: the chosen ones, else every lane. */
    const rangeTargets = () => (rangeLanes?.length ? rangeLanes : clipLaneIds(audioRef.current));
    const onRange = (edit: (a: AudioLanesSettings, range: TimeRange) => AudioLanesSettings) => {
      if (timeRange) apply((a) => edit(a, timeRange));
    };
    /** A new MIDI clip's length: four bars at the position line. */
    const midiClipMs = () => 4 * gridStepMs(grid, lineMs(), true);
    return {
      addLane: () => apply((a) => addLane(a)),
      /**
       * Adds a MIDI lane (ADR 0006) with an empty four-bar clip at the position line, to draw
       * into or record onto. Returns the new lane's id.
       */
      addMidiLane: (instrument?: LaneInstrument) => {
        const count = audioRef.current.lanes.filter((l) => l.kind === "midi").length;
        const lane = newMidiLane(`MIDI ${count + 1}`, instrument);
        const clip = newMidiClip("MIDI clip", lineMs(), midiClipMs());
        apply((a) => addClip(addLane(a, lane), lane.id, clip));
        return lane.id;
      },
      /** Adds an empty MIDI clip on a MIDI lane (default: four bars at the position line). */
      addMidiClip: (laneId: string, atMs: number = lineMs(), lengthMs: number = midiClipMs()) => {
        const clip = newMidiClip("MIDI clip", atMs, lengthMs);
        apply((a) => addClip(a, laneId, clip));
        return clip.id;
      },
      /** Changes what a MIDI lane sounds with. */
      setInstrument: (laneId: string, instrument: LaneInstrument) =>
        apply((a) => updateLane(a, laneId, { instrument })),
      /** Splits the clips crossing either edge of the time selection. */
      splitTimeRange: () => onRange((a, r) => splitAtRangeEdges(a, rangeTargets(), r)),
      /** Keeps only the parts of the clips inside the time selection. */
      trimToTimeRange: () => onRange((a, r) => trimToRange(a, rangeTargets(), r)),
      /** Removes the time selection on every lane and closes the gap. */
      removeTimeRange: () => {
        if (!timeRange) return;
        onRange(removeRangeClosingGap);
        setTimeRange(null);
      },
      /** Inserts empty space as long as the time selection at its start, on every lane. */
      insertSpace: () => onRange(insertSpaceAtRange),
      /** Splits at `atMs` (default: the position line). */
      split: (ids: readonly string[] = selection, atMs?: number) =>
        void splitAt(ids, atMs ?? lineMs()),
      /** Trims the start of the clips under `atMs` (default: the position line) to it. */
      trimStartToLine: (ids: readonly string[] = selection, atMs?: number) =>
        apply((a) => trimToLine(a, ids, "start", atMs ?? lineMs())),
      /** Trims the end of the clips under `atMs` (default: the position line) to it. */
      trimEndToLine: (ids: readonly string[] = selection, atMs?: number) =>
        apply((a) => trimToLine(a, ids, "end", atMs ?? lineMs())),
      glue: (ids: readonly string[] = selection) => apply((a) => glueClips(a, ids)),
      duplicate: (ids: readonly string[] = selection) =>
        apply((a) => regroupCopies(a, duplicateClips(a, withGroup(a, ids)))),
      /** Groups the clips (two or more), so they move, delete and select together. */
      group: (ids: readonly string[] = selection) => apply((a) => groupClips(a, ids)),
      ungroup: (ids: readonly string[] = selection) => apply((a) => ungroupClips(a, ids)),
      remove,
      copy,
      cut: (ids: readonly string[] = selection) => {
        copy(ids);
        remove(ids);
      },
      /** Pastes on a lane at `atMs` (default: the position line). */
      paste: (laneId: string, atMs?: number) =>
        apply((a) => pasteClips(a, laneId, freshGroups(clipboard.current), atMs ?? lineMs())),
      /** Moves the selected clips by one beat (a bar with `big`; 10 ms with snap off). */
      nudge: (direction: -1 | 1, big: boolean) =>
        apply((a) =>
          groupLeaders(a, withGroup(a, selection)).reduce((next, id) => {
            const found = findClip(next, id);
            if (!found) return next;
            const step =
              snap === "off" && !big
                ? 10
                : gridStepMs(grid, found.clip.startMs, big || snap === "bar");
            return moveClipGroup(next, id, found.clip.startMs + direction * step);
          }, a),
        ),
    };
  }, [apply, grid, lineMs, rangeLanes, selection, setTimeRange, snap, splitAt, timeRange]);

  /** Selects clips, each with its whole group (`alone`: just these clips). */
  const select = useCallback(
    (ids: readonly string[], alone = false) =>
      setSelection(alone ? ids : withGroup(audioRef.current, ids)),
    [],
  );

  return {
    audio,
    infos,
    missing,
    selection,
    select,
    editCursorMs,
    setEditCursorMs,
    /** Moves the edit cursor along with playback (without moving playback again). */
    followPosition,
    snap,
    setSnap,
    snapTo,
    /** The song's bars and beats on the audio timeline. */
    grid,
    /** The time selection on the audio timeline (null: none). */
    timeRange,
    setTimeRange,
    rangeLanes,
    setRangeLanes,
    apply,
    applyQuiet,
    beginGesture,
    undo,
    redo,
    canUndo: steps.undo > 0,
    canRedo: steps.redo > 0,
    lastEditAt,
    canPaste: clipboardSize > 0,
    /** Where the position line is now (the playhead while playing). */
    lineMs,
    importFiles,
    chooseFile,
    commands,
    /** The lanes changed since the song was opened or last saved (#280). */
    edited,
    /** The same, as it is right now (a menu command right after an edit sees it). */
    isEdited,
    /** The song was saved: the lanes are no unsaved change any more. */
    markSaved,
    /** Whether the lanes are heard with the engine in use. */
  };
}

/** A beat (or a bar) in ms at a point of the song, for nudging clips. */
export function gridStepMs(grid: SongGrid, ms: number, bar: boolean): number {
  const times = grid.barTimes;
  let i = 0;
  while (i + 2 < times.length && times[i + 1]! <= ms) i++;
  const length = (times[i + 1] ?? times[i]! + 2000) - times[i]!;
  return bar ? length : length / (grid.beats[i] ?? 4);
}

export type AudioLanesController = ReturnType<typeof useAudioLanes>;
