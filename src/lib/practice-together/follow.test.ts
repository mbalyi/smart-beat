import {
  followScroll,
  followStep,
  followedPlayer,
  keyEndsFollow,
} from "@/lib/practice-together/follow";
import { presenceOf, type RemotePlayer } from "@/lib/practice-together/shared-editing";
import { ScoreEditor } from "@/lib/score/editor";
import { EditSync } from "@/lib/score/ops/collab";
import { practiceSong } from "@/test/shared-edit";

/** One tab as two players see it: the same ids, so a cursor of one is found by the other. */
function twoPlayers() {
  const score = practiceSong();
  const ann = new ScoreEditor(score);
  const sync = new EditSync(ann, { send: () => {}, reset: () => {} }, "host");
  return { score, ann, sync };
}

const player = (id: string, cur: RemotePlayer["cur"]): RemotePlayer => ({
  id,
  name: id,
  hue: 10,
  cur,
});

describe("followedPlayer", () => {
  const players = [player("ann", null), player("bob", null)];
  it("finds the followed player while they are in the session", () => {
    expect(followedPlayer(players, "bob")?.id).toBe("bob");
  });
  it("is null when nobody is followed or the player left", () => {
    expect(followedPlayer(players, null)).toBeNull();
    expect(followedPlayer(players, "cid")).toBeNull();
    expect(followedPlayer([], "ann")).toBeNull();
  });
});

describe("followStep", () => {
  it("scrolls to the player's beat without a switch when their track is shown", () => {
    const { score, ann, sync } = twoPlayers();
    ann.setCursorTo({ bar: 2, beat: 1 });
    const step = followStep(
      sync,
      score.tracks,
      score.tracks[0]!,
      player("ann", presenceOf(ann, sync)),
    );
    expect(step?.track).toBeNull();
    expect(step?.beat.voice.bar.index).toBe(2);
    expect(step?.beat.index).toBe(1);
  });

  it("shows the player's track when another one is shown", () => {
    const { score, ann, sync } = twoPlayers();
    ann.setTrack(1);
    ann.setCursorTo({ bar: 3, beat: 0 });
    const step = followStep(
      sync,
      score.tracks,
      score.tracks[0]!,
      player("ann", presenceOf(ann, sync)),
    );
    expect(step?.track).toBe(1);
    expect(step?.beat.voice.bar.staff.track).toBe(score.tracks[1]);
    expect(step?.beat.voice.bar.index).toBe(3);
  });

  it("shows the player's track when no track is shown (only the lanes)", () => {
    const { score, ann, sync } = twoPlayers();
    const step = followStep(sync, score.tracks, null, player("ann", presenceOf(ann, sync)));
    expect(step?.track).toBe(0);
  });

  it("does nothing without a cursor, without shared editing or for a part this tab lacks", () => {
    const { score, ann, sync } = twoPlayers();
    const cur = presenceOf(ann, sync)!;
    expect(followStep(sync, score.tracks, score.tracks[0]!, player("ann", null))).toBeNull();
    expect(followStep(null, score.tracks, score.tracks[0]!, player("ann", cur))).toBeNull();
    expect(followStep(sync, score.tracks, score.tracks[0]!, null)).toBeNull();
    const missing = { ...cur, beat: "nobody-1" };
    expect(followStep(sync, score.tracks, score.tracks[0]!, player("ann", missing))).toBeNull();
    // A track that is not in this list (the tab changed under the player) is not followed.
    expect(followStep(sync, score.tracks.slice(1), null, player("ann", cur))).toBeNull();
  });

  it("only reads: the follower's own editor is not moved", () => {
    const { score, ann, sync } = twoPlayers();
    const me = new ScoreEditor(score);
    ann.setTrack(2);
    const before = { ...me.cursor };
    followStep(sync, score.tracks, score.tracks[0]!, player("ann", presenceOf(ann, sync)));
    expect(me.cursor).toEqual(before);
    expect(me.edited).toBe(false);
  });
});

describe("followScroll", () => {
  const view = { left: 0, top: 0, width: 400, height: 300 };
  it("stays while the beat is in view", () => {
    expect(followScroll({ x: 10, y: 10, w: 20, h: 40 }, view)).toBeNull();
  });
  it("scrolls just far enough to bring the beat in", () => {
    expect(followScroll({ x: 10, y: 900, w: 20, h: 40 }, view)).toEqual({ left: 0, top: 664 });
    expect(followScroll({ x: 1000, y: 10, w: 20, h: 40 }, view)).toEqual({ left: 644, top: 0 });
  });
  it("keeps room around a beat that only just fits, so its cursor is not cut at the edge", () => {
    // The beat ends 4 px above the bottom: without room, the view would not move at all.
    expect(followScroll({ x: 10, y: 200, w: 20, h: 96 }, view)).toEqual({ left: 0, top: 20 });
  });
  it("does nothing without a place to go", () => {
    expect(followScroll(null, view)).toBeNull();
  });
});

describe("keyEndsFollow", () => {
  it("ends on keys that scroll, move the cursor or type", () => {
    for (const key of ["ArrowDown", "PageDown", "Home", " ", "5", "a", "Delete", "Backspace"]) {
      expect(keyEndsFollow({ key })).toBe(true);
    }
  });
  it("does not end on modifiers, Tab, Escape (handled apart) or a shortcut", () => {
    for (const key of ["Shift", "Meta", "Control", "Alt", "Tab", "Escape"]) {
      expect(keyEndsFollow({ key })).toBe(false);
    }
    expect(keyEndsFollow({ key: "c", metaKey: true })).toBe(false);
  });
});
