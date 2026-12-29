import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ControlTip } from "@/components/ui/tip";
import type { GroupTransport, TogetherPlayback } from "@/hooks/use-practice-together";
import { cn } from "@/lib/utils";

/** What plays on this computer, as the status line says it. */
const STATUS: Record<Exclude<TogetherPlayback, null>, string> = {
  group: "Playing together",
  solo: "Playing solo",
};

/**
 * Edit together's "Play together" controls in the toolbar (#281). The toolbar's own transport
 * plays only on this computer; these start, pause and stop everyone in the session at the same
 * moment (with the host's speed, loop and metronome). Anyone in the session can use them. A Play
 * together stops this computer's solo playback first, and the status says which one is running.
 */
export function GroupTransportControls({
  group,
  playback,
  disabled = false,
  disabledReason,
}: {
  group: GroupTransport;
  playback: TogetherPlayback;
  /** Nothing can start yet (the song is not loaded, or the clocks are not in sync). */
  disabled?: boolean;
  /** Why it cannot start yet, for the tooltip. */
  disabledReason?: string;
}) {
  const together = playback === "group";
  const playLabel = together ? "Pause together" : "Play together";
  return (
    <div
      role="group"
      aria-label="Play together"
      data-tour="edit-together-play"
      data-testid="group-transport"
      data-playback={playback ?? "none"}
      className={cn(
        "flex h-8 items-center gap-1 rounded-lg border bg-card px-1.5",
        together && "border-primary ring-2 ring-primary/30",
      )}
    >
      <span aria-hidden="true" className="px-1 text-xs font-semibold max-xl:sr-only">
        Play together
      </span>
      <ControlTip
        label={disabled ? (disabledReason ?? playLabel) : `${playLabel}: for everyone`}
        disabled={disabled}
      >
        <Button
          type="button"
          size="icon-sm"
          className="rounded-full"
          aria-label={playLabel}
          disabled={disabled}
          onClick={together ? group.pause : group.play}
        >
          {together ? <PauseIcon aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
        </Button>
      </ControlTip>
      <ControlTip label="Stop together: for everyone" disabled={disabled}>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label="Stop together"
          disabled={disabled}
          onClick={group.stop}
        >
          <SquareIcon aria-hidden="true" />
        </Button>
      </ControlTip>
      <span
        role="status"
        data-testid="playback-status"
        className={cn(
          "px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums max-lg:sr-only",
          together && "font-semibold text-foreground",
        )}
      >
        {playback ? STATUS[playback] : ""}
      </span>
    </div>
  );
}
