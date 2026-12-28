import type { MixerSettings } from "@/lib/tauri";

/** The audio lanes of a mix (both forms): what only Save stores (#280). */
export type SavedLanes = Pick<MixerSettings, "audio" | "audioTrack">;

/** The lanes part of a mix. */
export const lanesPart = (mix: MixerSettings): SavedLanes => ({
  audio: mix.audio,
  audioTrack: mix.audioTrack,
});

/**
 * The mix kept for a song while it is open (saved shortly after each change): the mixer as it
 * is (volume, mute, effects, sounds...) with the audio lanes as they were last saved. Lanes and
 * their files are stored only by Save, so Discard really discards them (#280).
 */
export function autosavedMix(mix: MixerSettings, savedLanes: SavedLanes): MixerSettings {
  const next: MixerSettings = { ...mix };
  delete next.audio;
  delete next.audioTrack;
  if (savedLanes.audio) next.audio = savedLanes.audio;
  if (savedLanes.audioTrack) next.audioTrack = savedLanes.audioTrack;
  return next;
}
