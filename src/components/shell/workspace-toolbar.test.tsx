import { screen } from "@testing-library/react";

import { TogetherButton } from "@/components/practice-together/sync-quality";
import { WorkspaceToolbar } from "@/components/shell/workspace-toolbar";
import { parseScore } from "@/lib/score/score";
import { renderWithProviders } from "@/test/render";
import { fixtureBytes } from "@/test/score";
import { backend, mockTauri } from "@/test/tauri";

const { summary } = parseScore(fixtureBytes("practice-song.gp"));

function renderToolbar(over: Partial<Parameters<typeof WorkspaceToolbar>[0]> = {}) {
  const handlers = {
    onPlayPause: vi.fn(),
    onStop: vi.fn(),
    onSeekBar: vi.fn(),
  };
  const utils = renderWithProviders(
    <WorkspaceToolbar
      title="Song"
      summary={summary}
      trackIndex={0}
      onTrackChange={vi.fn()}
      view={{ notation: "score-tab", rhythm: false }}
      onViewChange={vi.fn()}
      layout="page"
      onLayoutChange={vi.fn()}
      zoom={100}
      onZoomChange={vi.fn()}
      onOpen={vi.fn()}
      editing={false}
      onToggleEditing={vi.fn()}
      edited={false}
      undoLabel={null}
      redoLabel={null}
      onUndo={vi.fn()}
      onRedo={vi.fn()}
      ready
      playing={false}
      position={{ currentMs: 0, endMs: 1000, bpm: 120 }}
      bar={2}
      barCount={8}
      {...handlers}
      instrumentView={false}
      instrumentLabel="Fretboard"
      onToggleInstrumentView={vi.fn()}
      inspectorOpen={false}
      onToggleInspector={vi.fn()}
      mixerOpen={false}
      onToggleMixer={vi.fn()}
      practiceView={false}
      onTogglePracticeView={vi.fn()}
      {...over}
    />,
  );
  return { ...utils, ...handlers };
}

const TRANSPORT = ["First bar", "Previous bar", "Play", "Stop", "Next bar", "Last bar"];

describe("WorkspaceToolbar: Practice together (#158)", () => {
  it("lets the transport work as usual", async () => {
    const { user, onPlayPause, onStop, onSeekBar } = renderToolbar();
    for (const name of TRANSPORT) {
      expect(screen.getByRole("button", { name })).toBeEnabled();
    }
    await user.click(screen.getByRole("button", { name: "Play" }));
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await user.click(screen.getByRole("button", { name: "Next bar" }));
    expect(onPlayPause).toHaveBeenCalled();
    expect(onStop).toHaveBeenCalled();
    expect(onSeekBar).toHaveBeenCalledWith(3);
  });

  it("has a Practice together button beside Record to Tab before a session starts", async () => {
    const onOpen = vi.fn();
    const { user } = renderToolbar({
      record: <button type="button">Record to Tab</button>,
      together: <TogetherButton state={null} onOpen={onOpen} />,
    });
    const buttons = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(buttons.indexOf("Practice together")).toBe(buttons.indexOf("Record to Tab") + 1);
    await user.click(screen.getByRole("button", { name: "Practice together" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("shows the session chip it is given", () => {
    renderToolbar({ together: <button type="button">Chip here</button> });
    expect(screen.getByRole("button", { name: "Chip here" })).toBeInTheDocument();
  });
});

describe("WorkspaceToolbar: Edit together (#281)", () => {
  it("holds the solo Play while a Play together runs, and says why; Stop stays", async () => {
    const { user, onPlayPause, onStop } = renderToolbar({
      playing: true,
      playLocked: "Group playback is running",
    });
    const pause = screen.getByRole("button", { name: "Pause" });
    expect(pause).toBeDisabled();
    await user.hover(pause.parentElement!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Group playback is running");
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(onPlayPause).not.toHaveBeenCalled();
  });
});

describe("WorkspaceToolbar: the layout choice", () => {
  it("offers both layouts, and says why the page layout is off while it is locked", async () => {
    const onLayoutChange = vi.fn();
    const { unmount } = renderToolbar({ layout: "horizontal", onLayoutChange });
    expect(screen.getByRole("radio", { name: "Page" })).toBeEnabled();
    unmount();

    const reason = "Audio lanes are shown under the tabs, which needs the continuous layout.";
    const locked = renderToolbar({
      layout: "horizontal",
      onLayoutChange,
      pageLayoutLocked: reason,
    });
    const page = screen.getByRole("radio", { name: "Page" });
    expect(page).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Continuous" })).toBeEnabled();
    await locked.user.click(page);
    expect(onLayoutChange).not.toHaveBeenCalled();
    // The reason shows on hover, even though a disabled control gets no pointer events itself.
    await locked.user.hover(page.parentElement!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(reason);
  });
});

describe("WorkspaceToolbar: the star (#279)", () => {
  it("has no star for a song that is not saved", () => {
    renderToolbar();
    expect(screen.queryByTestId("favourite-button")).not.toBeInTheDocument();
  });

  it("stars and unstars the saved song, with its name and pressed state", async () => {
    mockTauri();
    const { user } = renderToolbar({ favourite: { path: "/Songs/riff.gp5", name: "Riff" } });
    const star = screen.getByRole("button", { name: "Add Riff to Favourites" });
    expect(star).toHaveAttribute("aria-pressed", "false");
    await user.click(star);
    expect(backend.favourites).toEqual([{ kind: "tab", path: "/Songs/riff.gp5" }]);
    const on = screen.getByRole("button", { name: "Remove Riff from Favourites" });
    expect(on).toHaveAttribute("aria-pressed", "true");
    // The keyboard works too.
    on.focus();
    await user.keyboard("{Enter}");
    expect(backend.favourites).toEqual([]);
    expect(screen.getByRole("button", { name: "Add Riff to Favourites" })).toBeInTheDocument();
  });
});
