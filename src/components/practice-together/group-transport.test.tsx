import { screen, within } from "@testing-library/react";

import { GroupTransportControls } from "@/components/practice-together/group-transport";
import type { GroupTransport, TogetherPlayback } from "@/hooks/use-practice-together";
import { expectNoA11yViolations } from "@/test/axe";
import { renderWithProviders } from "@/test/render";

function renderGroup(playback: TogetherPlayback = null, disabled = false) {
  const group: GroupTransport = { play: vi.fn(), pause: vi.fn(), stop: vi.fn() };
  const utils = renderWithProviders(
    <GroupTransportControls
      group={group}
      playback={playback}
      disabled={disabled}
      disabledReason="Wait until the clocks are in sync"
    />,
  );
  return { ...utils, group };
}

describe("GroupTransportControls (#281)", () => {
  it("is a labelled Play together group with Play and Stop for everyone", async () => {
    const { user, group } = renderGroup();
    const controls = screen.getByRole("group", { name: "Play together" });
    expect(controls).toHaveAttribute("data-tour", "edit-together-play");
    await user.click(within(controls).getByRole("button", { name: "Play together" }));
    expect(group.play).toHaveBeenCalledOnce();
    await user.click(within(controls).getByRole("button", { name: "Stop together" }));
    expect(group.stop).toHaveBeenCalledOnce();
    expect(group.pause).not.toHaveBeenCalled();
    expect(within(controls).getByRole("status")).toHaveTextContent("");
  });

  it("pauses everyone while a Play together runs, and says so", async () => {
    const { user, group } = renderGroup("group");
    const controls = screen.getByRole("group", { name: "Play together" });
    expect(within(controls).getByRole("status")).toHaveTextContent("Playing together");
    await user.click(within(controls).getByRole("button", { name: "Pause together" }));
    expect(group.pause).toHaveBeenCalledOnce();
    expect(group.play).not.toHaveBeenCalled();
  });

  it("says when this computer plays on its own", () => {
    renderGroup("solo");
    expect(screen.getByRole("status")).toHaveTextContent("Playing solo");
    // Play together is still there: it stops the solo playback and starts everyone.
    expect(screen.getByRole("button", { name: "Play together" })).toBeEnabled();
  });

  it("waits until it can start everyone", () => {
    renderGroup(null, true);
    expect(screen.getByRole("button", { name: "Play together" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Stop together" })).toBeDisabled();
  });

  it("has no accessibility violations", async () => {
    const { container } = renderGroup("group");
    await expectNoA11yViolations(container);
  });
});
