import { EditorClipboard, type ClipboardContent } from "@/lib/score/clipboard";

describe("EditorClipboard", () => {
  it("holds a single-track clip, and an all-tracks one with its parts (#278)", () => {
    const clipboard = new EditorClipboard();
    expect(clipboard.get()).toBeNull();

    const single: ClipboardContent = { kind: "stringed", bars: [] };
    clipboard.set(single);
    expect(clipboard.get()?.allTracks).toBeUndefined();

    const all: ClipboardContent = {
      kind: "stringed",
      bars: [],
      allTracks: {
        bar: 2,
        windows: [{ from: 960, to: Infinity }],
        tracks: [{ track: 0, kind: "stringed", voices: [[[]], [[]]] }],
      },
    };
    clipboard.set(all);
    expect(clipboard.get()?.allTracks?.bar).toBe(2);

    clipboard.clear();
    expect(clipboard.get()).toBeNull();
  });
});
