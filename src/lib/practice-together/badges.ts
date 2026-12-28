/** How a player's badge in the toolbar looks (#277): their initials, in their colour. */

/** Up to two letters for a name: the first of its first two words ("Ann Lee" → "AL"). */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0] ?? "");
  return letters.join("").toLocaleUpperCase() || "?";
}

/**
 * The badge's fill: the player's hue, dark enough that white initials read well (at least 4.5:1)
 * on every hue, in the light and the dark theme alike.
 */
export const badgeFill = (hue: number) => `hsl(${hue} 60% 25%)`;

/** The ring of a followed player's badge: the colour of their cursor on the tab. */
export const badgeRing = (hue: number) => `hsl(${hue} 70% 50%)`;
