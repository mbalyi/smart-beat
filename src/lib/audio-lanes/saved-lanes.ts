import type { AudioLanesSettings, MixerSettings } from "@/lib/tauri";

/** The audio lanes of a mix (both forms): what only Save stores (#280). */
export type SavedLanes = Pick<MixerSettings, "audio" | "audioTrack">;

/** The lanes part of a mix. */
export const lanesPart = (mix: MixerSettings): SavedLanes => ({
  audio: mix.audio,
  audioTrack: mix.audioTrack,
});

/**
 * A lane's (and a bus's) mixer settings: they keep saving themselves like the rest of the mixer,
 * so changing them is no unsaved change of the song (#280).
 */
const MIXER_FIELDS = ["volume", "pan", "mute", "solo"] as const;

type Mixable = Partial<Record<(typeof MIXER_FIELDS)[number], unknown>> & { id?: string };

/** `item` with the mixer settings of `from` (only the fields `item` has). */
function withMixerOf<T extends Mixable>(item: T, from: Mixable | undefined): T {
  if (!from) return item;
  const next = { ...item };
  for (const field of MIXER_FIELDS) {
    if (field in item && field in from) (next as Mixable)[field] = from[field];
  }
  return next;
}

/** The saved lanes with the mixer settings their lanes and buses have now. */
function savedWithMixer(
  saved: AudioLanesSettings,
  now: AudioLanesSettings | undefined,
): AudioLanesSettings {
  if (!now) return saved;
  const lanes = new Map(now.lanes.map((lane) => [lane.id, lane]));
  const buses = new Map(now.buses.map((bus) => [bus.id, bus]));
  return {
    ...saved,
    lanes: saved.lanes.map((lane) => withMixerOf(lane, lanes.get(lane.id))),
    buses: saved.buses.map((bus) => withMixerOf(bus, buses.get(bus.id))),
  };
}

/**
 * The mix kept for a song while it is open (saved shortly after each change): the mixer as it
 * is (volume, mute, effects, sounds...) with the audio lanes as they were last saved. Lanes and
 * their files are stored only by Save, so Discard really discards them (#280); the volume, pan,
 * mute and solo of each lane keep saving themselves, as the mixer does.
 */
export function autosavedMix(mix: MixerSettings, savedLanes: SavedLanes): MixerSettings {
  const next: MixerSettings = { ...mix };
  delete next.audio;
  delete next.audioTrack;
  if (savedLanes.audio) next.audio = savedWithMixer(savedLanes.audio, mix.audio);
  if (savedLanes.audioTrack) next.audioTrack = withMixerOf(savedLanes.audioTrack, mix.audioTrack);
  return next;
}

/** The lanes without their mixer settings, to compare. */
function withoutMixer(audio: AudioLanesSettings): unknown {
  const strip = (item: Mixable) => {
    const rest: Mixable = { ...item };
    for (const field of MIXER_FIELDS) delete rest[field];
    return rest;
  };
  return { ...audio, lanes: audio.lanes.map(strip), buses: audio.buses.map(strip) };
}

/**
 * Whether going from `before` to `after` changed the lanes beyond their mixer settings (volume,
 * pan, mute, solo): only that is an unsaved change of the song (#280).
 */
export function changesLanes(before: AudioLanesSettings, after: AudioLanesSettings): boolean {
  if (before === after) return false;
  if (
    before.lanes.length !== after.lanes.length ||
    before.buses.length !== after.buses.length ||
    before.sources.length !== after.sources.length
  ) {
    return true;
  }
  return JSON.stringify(withoutMixer(before)) !== JSON.stringify(withoutMixer(after));
}
