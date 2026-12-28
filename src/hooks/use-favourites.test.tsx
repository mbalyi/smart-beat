import { act, renderHook, waitFor } from "@testing-library/react";

import { sameFavourite, stemFavourite, tabFavourite, useFavourites } from "@/hooks/use-favourites";
import { backend, mockTauri } from "@/test/tauri";

describe("useFavourites (#279)", () => {
  it("loads the starred songs and tells whether one is starred", async () => {
    mockTauri();
    backend.favourites = [tabFavourite("/a.gp5"), stemFavourite("s1")];
    const { result } = renderHook(() => useFavourites());
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.has(tabFavourite("/a.gp5"))).toBe(true);
    expect(result.current.has(stemFavourite("s1"))).toBe(true);
    expect(result.current.has(tabFavourite("/b.gp5"))).toBe(false);
    expect(result.current.has(stemFavourite("/a.gp5"))).toBe(false);
  });

  it("keeps every user in step: a star in one place shows in all", async () => {
    const calls = mockTauri();
    const first = renderHook(() => useFavourites());
    const second = renderHook(() => useFavourites());
    await act(() => first.result.current.set(tabFavourite("/a.gp5"), true));
    expect(second.result.current.has(tabFavourite("/a.gp5"))).toBe(true);
    expect(backend.favourites).toEqual([tabFavourite("/a.gp5")]);
    expect(calls.filter((c) => c.cmd === "load_favourites")).toHaveLength(1);

    await act(() => second.result.current.set(tabFavourite("/a.gp5"), false));
    expect(first.result.current.has(tabFavourite("/a.gp5"))).toBe(false);
    first.unmount();
    second.unmount();
  });

  it("follows changes made elsewhere (another window, the menu)", async () => {
    mockTauri();
    const { result, unmount } = renderHook(() => useFavourites());
    await act(async () => {});
    const { emit } = await import("@tauri-apps/api/event");
    await act(() => emit("favourites-changed", [stemFavourite("s9")]));
    expect(result.current.items).toEqual([stemFavourite("s9")]);
    unmount();
  });

  it("goes back and says so when the change cannot be saved", async () => {
    mockTauri({
      set_favourite: () => {
        throw { kind: "io", message: "disk full" };
      },
    });
    const { result, unmount } = renderHook(() => useFavourites());
    await act(async () => {});
    await act(() => result.current.set(tabFavourite("/a.gp5"), true));
    expect(result.current.has(tabFavourite("/a.gp5"))).toBe(false);
    unmount();
  });

  it("compares tabs by path and separated songs by id", () => {
    expect(sameFavourite(tabFavourite("/a"), tabFavourite("/a"))).toBe(true);
    expect(sameFavourite(tabFavourite("/a"), stemFavourite("/a"))).toBe(false);
    expect(sameFavourite(stemFavourite("x"), stemFavourite("y"))).toBe(false);
  });
});
