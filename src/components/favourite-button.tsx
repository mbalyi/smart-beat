import { StarIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useFavourites } from "@/hooks/use-favourites";
import type { Favourite } from "@/lib/tauri";
import { cn } from "@/lib/utils";

/**
 * The star of a song (#279): adds it to Favourites, or takes it out again. Filled while the song
 * is starred; every star of the same song changes with it. A sibling of a card's own button,
 * never inside it (a button can't hold a button).
 */
export function FavouriteButton({
  item,
  name,
  size = "icon-lg",
  variant = "ghost",
  className,
}: {
  item: Favourite;
  /** The song's name, for the accessible name ("Add riff.gp5 to Favourites"). */
  name: string;
  size?: "icon-sm" | "icon" | "icon-lg";
  /** Ghost on the cards; outline among a toolbar's buttons. */
  variant?: "ghost" | "outline";
  className?: string;
}) {
  const { has, set } = useFavourites();
  const on = has(item);
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className={cn("shrink-0", variant === "ghost" && "rounded-full", className)}
      aria-label={on ? `Remove ${name} from Favourites` : `Add ${name} to Favourites`}
      aria-pressed={on}
      title={on ? "Remove from Favourites" : "Add to Favourites"}
      onClick={() => void set(item, !on)}
      data-testid="favourite-button"
    >
      <StarIcon aria-hidden="true" className={cn(on && "fill-brand-yellow text-brand-yellow")} />
    </Button>
  );
}
