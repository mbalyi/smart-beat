import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tip";
import { badgeFill, badgeRing, initialsOf } from "@/lib/practice-together/badges";
import { cn } from "@/lib/utils";

/** A player as a badge shows them: who they are and their colour. */
export interface BadgePlayer {
  id: string;
  name: string;
  /** Hue in degrees, the colour of their cursor on the tab. */
  hue: number;
}

/**
 * One round badge for each other player in a Practice together session (#277), in the toolbar.
 * A badge is a button: pressing it follows that player (the view goes where they are), pressing
 * it again stops. Plain props, so any session mode can show them.
 */
export function PlayerBadges({
  players,
  followingId,
  onFollow,
  className,
}: {
  players: readonly BadgePlayer[];
  /** The player being followed, if any. */
  followingId: string | null;
  /** Follow this player, or (null) stop following. */
  onFollow: (id: string | null) => void;
  className?: string;
}) {
  if (players.length === 0) return null;
  return (
    <div
      role="group"
      aria-label="Players"
      data-tour="player-badges"
      data-testid="player-badges"
      className={cn("flex shrink-0 items-center gap-1", className)}
    >
      {players.map((player) => {
        const following = player.id === followingId;
        return (
          <Tip key={player.id} label={player.name}>
            <button
              type="button"
              aria-label={`Follow ${player.name}`}
              aria-pressed={following}
              data-testid="player-badge"
              data-player={player.name}
              onClick={() => onFollow(following ? null : player.id)}
              className={cn(
                "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] leading-none font-semibold text-white transition-shadow select-none",
                "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring",
              )}
              style={{
                backgroundColor: badgeFill(player.hue),
                // Followed: a ring in their cursor's colour, apart from the badge by a gap.
                boxShadow: following
                  ? `0 0 0 2px var(--background), 0 0 0 4px ${badgeRing(player.hue)}`
                  : undefined,
              }}
            >
              <span aria-hidden="true">{initialsOf(player.name)}</span>
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

/** "Following Ann", with a button to stop, while a player is followed (#277). */
export function FollowChip({ name, onStop }: { name: string; onStop: () => void }) {
  return (
    <div
      data-testid="follow-chip"
      className="flex h-7 shrink-0 items-center gap-1 rounded-full border bg-background pr-0.5 pl-2.5 text-sm"
    >
      <span role="status">Following {name}</span>
      <Tip label="Stop following">
        <Button
          variant="ghost"
          size="icon-xs"
          className="rounded-full"
          aria-label="Stop following"
          onClick={onStop}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </Tip>
    </div>
  );
}
