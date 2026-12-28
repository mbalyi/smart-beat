import { act, renderHook, waitFor } from "@testing-library/react";

import { useRecentFiles } from "@/hooks/use-recent-files";
import { emitOpenRecent, mockTauri, backend, OLD_RECENT_MS } from "@/test/tauri";

const paths = (list: readonly { path: string }[]) => list.map((entry) => entry.path);

describe("useRecentFiles", () => {
  it("loads the list, and again when the version changes", async () => {
    mockTauri();
    backend.recent = ["/a.gp5", "/b.gp5"];
    const { result, rerender } = renderHook(({ version }) => useRecentFiles(() => {}, version), {
      initialProps: { version: 0 },
    });
    await waitFor(() => expect(paths(result.current)).toEqual(["/a.gp5", "/b.gp5"]));
    expect(result.current[0]).toEqual({ path: "/a.gp5", openedAt: OLD_RECENT_MS });

    backend.recent = ["/c.gp5"];
    rerender({ version: 1 });
    await waitFor(() => expect(paths(result.current)).toEqual(["/c.gp5"]));
  });

  it("comes with the time each song was last used", async () => {
    mockTauri();
    backend.recent = ["/b.gp5", "/a.gp5"];
    backend.recentTimes.set("/b.gp5", 2000).set("/a.gp5", 1000);
    const { result } = renderHook(() => useRecentFiles(() => {}));
    await waitFor(() =>
      expect(result.current).toEqual([
        { path: "/b.gp5", openedAt: 2000 },
        { path: "/a.gp5", openedAt: 1000 },
      ]),
    );
  });

  it("is read again each time the start screen is shown", async () => {
    mockTauri();
    backend.recent = ["/a.gp5"];
    const { result, rerender } = renderHook(({ shown }) => useRecentFiles(() => {}, 0, shown), {
      initialProps: { shown: true },
    });
    await waitFor(() => expect(paths(result.current)).toEqual(["/a.gp5"]));
    rerender({ shown: false });
    backend.recent = ["/b.gp5", "/a.gp5"];
    rerender({ shown: true });
    await waitFor(() => expect(paths(result.current)).toEqual(["/b.gp5", "/a.gp5"]));
  });

  it("is read at the start even when a song is shown first", async () => {
    // Opening Smart Beat with a file: the Practice together launcher still lists Recent.
    mockTauri();
    backend.recent = ["/a.gp5"];
    const { result } = renderHook(() => useRecentFiles(() => {}, 0, false));
    await waitFor(() => expect(paths(result.current)).toEqual(["/a.gp5"]));
  });

  it("is empty in a browser", async () => {
    const { result } = renderHook(() => useRecentFiles(() => {}));
    await act(async () => {});
    expect(result.current).toEqual([]);
  });

  it("calls back with the path of File › Open Recent, and follows Clear Menu", async () => {
    mockTauri();
    backend.recent = ["/a.gp5"];
    const onOpen = vi.fn();
    const { result, unmount } = renderHook(() => useRecentFiles(onOpen));
    await waitFor(() => expect(paths(result.current)).toEqual(["/a.gp5"]));

    await act(() => emitOpenRecent("/a.gp5"));
    expect(onOpen).toHaveBeenCalledWith("/a.gp5");

    const { emit } = await import("@tauri-apps/api/event");
    backend.recent = [];
    await act(() => emit("recent-changed", []));
    expect(result.current).toEqual([]);

    unmount();
    await emitOpenRecent("/b.gp5");
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("shows the paths a native change sends at once, with their times read again", async () => {
    mockTauri();
    const { result } = renderHook(() => useRecentFiles(() => {}));
    await act(async () => {});
    backend.recent = ["/b.gp5", "/a.gp5"];
    backend.recentTimes.set("/b.gp5", 2000).set("/a.gp5", 1000);
    const { emit } = await import("@tauri-apps/api/event");
    await act(() => emit("recent-changed", ["/b.gp5", "/a.gp5"]));
    await waitFor(() =>
      expect(result.current).toEqual([
        { path: "/b.gp5", openedAt: 2000 },
        { path: "/a.gp5", openedAt: 1000 },
      ]),
    );
  });

  it("survives a list that cannot be loaded", async () => {
    mockTauri({
      load_recent_entries: () => {
        throw { kind: "io", message: "disk error" };
      },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => useRecentFiles(() => {}));
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(result.current).toEqual([]);
  });
});
