import { isInFolder, lastUsed, recentEntries, RECENT_CARDS } from "@/components/stems/stem-recent";
import { STEM_SONG } from "@/test/tauri";

const stem = (id: string, createdAtMs: number, lastOpened: number | null = null) => ({
  ...STEM_SONG,
  id,
  name: id,
  createdAtMs,
  lastOpened,
});
/** Songs opened at `time`, `time - 1`, ... (newest first, as `load_recent_entries` lists them). */
const songs = (count: number, time = 0) =>
  Array.from({ length: count }, (_, i) => ({ path: `/Songs/s${i}.gp5`, openedAt: time - i }));
const label = (entry: ReturnType<typeof recentEntries>[number]) =>
  entry.kind === "stem" ? `stem:${entry.song.id}` : entry.path;

describe("recentEntries", () => {
  it("uses the time a song was opened, else the time it was made", () => {
    expect(lastUsed(stem("a", 100))).toBe(100);
    expect(lastUsed(stem("a", 100, 900))).toBe(900);
  });

  it("mixes tabs and separated songs by the time each was last used, newest first", () => {
    const tabs = [
      { path: "/Songs/new.gp5", openedAt: 1000 },
      { path: "/Songs/mid.gp5", openedAt: 400 },
      { path: "/Songs/old.gp5", openedAt: 10 },
    ];
    const entries = recentEntries(tabs, [stem("a", 100), stem("b", 50, 500), stem("c", 300)]);
    expect(entries.map(label)).toEqual([
      "/Songs/new.gp5",
      "stem:b",
      "/Songs/mid.gp5",
      "stem:c",
      "stem:a",
      "/Songs/old.gp5",
    ]);
  });

  it("no longer puts separated songs first: a tab opened after them comes before them", () => {
    const entries = recentEntries([{ path: "/Songs/x.gp5", openedAt: 2000 }], [stem("a", 1000)]);
    expect(entries.map(label)).toEqual(["/Songs/x.gp5", "stem:a"]);
  });

  it("keeps the tabs in their own order, the order of File › Open Recent", () => {
    const tabs = [
      { path: "/Songs/b.gp5", openedAt: 500 },
      { path: "/Songs/a.gp5", openedAt: 500 },
    ];
    expect(recentEntries(tabs, [stem("s", 500)]).map(label)).toEqual([
      "/Songs/b.gp5",
      "/Songs/a.gp5",
      "stem:s",
    ]);
  });

  it("stops at ten cards: the oldest of either kind drop off", () => {
    const many = Array.from({ length: 8 }, (_, i) => stem(`m${i}`, 1000 + i));
    const entries = recentEntries(songs(10, 2000), many);
    expect(entries).toHaveLength(RECENT_CARDS);
    // The songs are all newer: no room is kept for separated songs any more.
    expect(entries.filter((entry) => entry.kind === "stem")).toHaveLength(0);
    const older = recentEntries(songs(10, 500), many);
    expect(older.filter((entry) => entry.kind === "stem")).toHaveLength(8);
    expect(older.filter((entry) => entry.kind === "song")).toHaveLength(2);
    expect(
      recentEntries(
        [],
        Array.from({ length: 12 }, (_, i) => stem(`m${i}`, i)),
      ),
    ).toHaveLength(RECENT_CARDS);
  });

  it("shows only the songs when nothing was separated", () => {
    expect(recentEntries(songs(3), []).map(label)).toEqual(songs(3).map((s) => s.path));
    expect(recentEntries([], [])).toEqual([]);
  });
});

describe("isInFolder", () => {
  it("matches a path inside the folder, whatever the separators or a trailing slash", () => {
    expect(isInFolder("/Users/me/Dropbox/a.sbstems", "/Users/me/Dropbox")).toBe(true);
    expect(isInFolder("/Users/me/Dropbox/sub/a.sbstems", "/Users/me/Dropbox/")).toBe(true);
    expect(isInFolder("C:\\Users\\Me\\OneDrive\\a.sbstems", "c:/users/me/onedrive")).toBe(true);
  });

  it("does not match a sibling folder with the same prefix, another folder, or no folder", () => {
    expect(isInFolder("/Users/me/Dropbox-old/a.sbstems", "/Users/me/Dropbox")).toBe(false);
    expect(isInFolder("/Users/me/Music/a.sbstems", "/Users/me/Dropbox")).toBe(false);
    expect(isInFolder("/Users/me/Dropbox", "/Users/me/Dropbox")).toBe(false);
    expect(isInFolder("/Users/me/Dropbox/a.sbstems", null)).toBe(false);
    expect(isInFolder("/a.sbstems", "")).toBe(false);
  });
});
