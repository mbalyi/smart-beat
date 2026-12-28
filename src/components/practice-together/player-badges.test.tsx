import { screen } from "@testing-library/react";
import { useState } from "react";

import {
  FollowChip,
  PlayerBadges,
  type BadgePlayer,
} from "@/components/practice-together/player-badges";
import { badgeFill, initialsOf } from "@/lib/practice-together/badges";
import { hueOf } from "@/lib/practice-together/shared-editing";
import { expectNoA11yViolations } from "@/test/axe";
import { renderWithProviders } from "@/test/render";

const PLAYERS: BadgePlayer[] = [
  { id: "host", name: "Host", hue: hueOf("host") },
  { id: "ann0", name: "Ann Lee", hue: hueOf("ann0") },
  { id: "bob0", name: "bob", hue: hueOf("bob0") },
];

/** The badges with following kept in state, as the workspace does. */
function Harness({
  players = PLAYERS,
  onFollow,
}: {
  players?: BadgePlayer[];
  onFollow?: (id: string | null) => void;
}) {
  const [following, setFollowing] = useState<string | null>(null);
  const name = players.find((p) => p.id === following)?.name;
  return (
    <>
      <PlayerBadges
        players={players}
        followingId={following}
        onFollow={(id) => {
          onFollow?.(id);
          setFollowing(id);
        }}
      />
      {name && <FollowChip name={name} onStop={() => setFollowing(null)} />}
    </>
  );
}

describe("initialsOf", () => {
  it("takes the first letter of the first two words, in capitals", () => {
    expect(initialsOf("Ann Lee")).toBe("AL");
    expect(initialsOf("bob")).toBe("B");
    expect(initialsOf("  maria   de la cruz ")).toBe("MD");
    expect(initialsOf("Émile")).toBe("É");
    expect(initialsOf("")).toBe("?");
  });
});

describe("PlayerBadges", () => {
  it("shows one badge per player, with their initials and colour, named after following them", () => {
    renderWithProviders(<Harness />);
    const group = screen.getByRole("group", { name: "Players" });
    expect(group).toHaveAttribute("data-tour", "player-badges");
    const badges = screen.getAllByRole("button", { name: /^Follow / });
    expect(badges.map((b) => b.textContent)).toEqual(["H", "AL", "B"]);
    const ann = screen.getByRole("button", { name: "Follow Ann Lee" });
    expect(ann).toHaveAttribute("aria-pressed", "false");
    expect(ann.style.backgroundColor).not.toBe("");
    expect(badgeFill(PLAYERS[1]!.hue)).toContain(`${PLAYERS[1]!.hue}`);
  });

  it("shows the player's name in a tooltip", async () => {
    const { user } = renderWithProviders(<Harness />);
    await user.hover(screen.getByRole("button", { name: "Follow Ann Lee" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Ann Lee");
  });

  it("follows on a click, says so, and stops on a second click", async () => {
    const onFollow = vi.fn();
    const { user } = renderWithProviders(<Harness onFollow={onFollow} />);
    const ann = screen.getByRole("button", { name: "Follow Ann Lee" });
    await user.click(ann);
    expect(onFollow).toHaveBeenLastCalledWith("ann0");
    expect(ann).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Following Ann Lee");
    // Another badge follows that player instead.
    await user.click(screen.getByRole("button", { name: "Follow bob" }));
    expect(onFollow).toHaveBeenLastCalledWith("bob0");
    expect(ann).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Following bob");
    await user.click(screen.getByRole("button", { name: "Follow bob" }));
    expect(onFollow).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("works from the keyboard: Tab to a badge, Enter or Space to follow and stop", async () => {
    const { user } = renderWithProviders(<Harness />);
    await user.tab();
    expect(screen.getByRole("button", { name: "Follow Host" })).toHaveFocus();
    await user.tab();
    const ann = screen.getByRole("button", { name: "Follow Ann Lee" });
    expect(ann).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(ann).toHaveAttribute("aria-pressed", "true");
    await user.keyboard(" ");
    expect(ann).toHaveAttribute("aria-pressed", "false");
  });

  it("the chip's button stops following", async () => {
    const { user } = renderWithProviders(<Harness />);
    await user.click(screen.getByRole("button", { name: "Follow Host" }));
    await user.click(screen.getByRole("button", { name: "Stop following" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Follow Host" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("shows nothing without other players", () => {
    renderWithProviders(<Harness players={[]} />);
    expect(screen.queryByRole("group", { name: "Players" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("player-badge")).not.toBeInTheDocument();
  });

  it("has no accessibility violations, with and without a player followed", async () => {
    const { user, container } = renderWithProviders(<Harness />);
    await expectNoA11yViolations(container);
    await user.click(screen.getByRole("button", { name: "Follow Ann Lee" }));
    await expectNoA11yViolations(container);
  });
});
