import { describe, expect, it } from "vitest";

import { autosavedMix, changesLanes, lanesPart } from "@/lib/audio-lanes/saved-lanes";
import { EMPTY_AUDIO, newLane } from "@/lib/audio-lanes/model";
import type { AudioTrackSettings, MixerSettings } from "@/lib/tauri";

const saved = { ...EMPTY_AUDIO, lanes: [newLane("Saved", "lane-saved")] };
const edited = {
  ...EMPTY_AUDIO,
  lanes: [newLane("Saved", "lane-saved"), newLane("New", "lane-new")],
};
const mix = (audio?: MixerSettings["audio"]): MixerSettings => ({
  version: 3,
  master: 0.7,
  tracks: [{ volume: 0.5, pan: 0, mute: true, solo: false }],
  ...(audio && { audio }),
});

describe("autosavedMix (#280)", () => {
  it("keeps the mixer as it is and the lanes as they were saved", () => {
    const kept = autosavedMix(mix(edited), lanesPart(mix(saved)));
    expect(kept.master).toBe(0.7);
    expect(kept.tracks[0]).toMatchObject({ volume: 0.5, mute: true });
    expect(kept.audio).toEqual(saved);
  });

  it("keeps no lanes for a song saved without any", () => {
    const kept = autosavedMix(mix(edited), lanesPart(mix()));
    expect(kept).not.toHaveProperty("audio");
    expect(kept).not.toHaveProperty("audioTrack");
  });

  it("keeps an old audio track the song was opened with", () => {
    const track = { path: "/music/take.wav" } as unknown as AudioTrackSettings;
    const opened = { ...mix(), audioTrack: track };
    expect(autosavedMix(mix(edited), lanesPart(opened)).audioTrack).toBe(track);
  });

  it("does not change the mix it is given", () => {
    const current = mix(edited);
    autosavedMix(current, lanesPart(mix()));
    expect(current.audio).toBe(edited);
  });
});

describe("a lane's mixer settings keep saving themselves (#280)", () => {
  const muted = {
    ...saved,
    lanes: saved.lanes.map((lane) => ({ ...lane, mute: true, volume: 0.25, pan: -0.5 })),
  };

  it("keeps the volume, pan and mute a saved lane has now", () => {
    const kept = autosavedMix(mix(muted), lanesPart(mix(saved)));
    expect(kept.audio?.lanes[0]).toMatchObject({ mute: true, volume: 0.25, pan: -0.5 });
    // The rest of the lane is as it was saved.
    expect({ ...kept.audio!.lanes[0], mute: false, volume: 1, pan: 0 }).toEqual({
      ...saved.lanes[0],
      mute: false,
      volume: 1,
      pan: 0,
    });
  });

  it("keeps a lane added since the save out, whatever its mixer settings", () => {
    const kept = autosavedMix(mix(edited), lanesPart(mix(saved)));
    expect(kept.audio?.lanes.map((l) => l.id)).toEqual(["lane-saved"]);
  });

  it("does not count a lane's volume, pan, mute or solo as an unsaved change", () => {
    expect(changesLanes(saved, muted)).toBe(false);
    expect(
      changesLanes(saved, { ...saved, lanes: saved.lanes.map((l) => ({ ...l, solo: true })) }),
    ).toBe(false);
  });

  it("counts every other change of the lanes", () => {
    expect(changesLanes(saved, edited)).toBe(true);
    expect(
      changesLanes(saved, { ...saved, lanes: saved.lanes.map((l) => ({ ...l, name: "Renamed" })) }),
    ).toBe(true);
    expect(changesLanes(saved, { ...saved, ripple: "all" })).toBe(true);
  });
});
