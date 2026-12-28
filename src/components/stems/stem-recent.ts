import type { RecentFile, StemSong } from "@/lib/tauri";

/** How many cards the Recent grid shows in all (the same as File › Open Recent remembers). */
export const RECENT_CARDS = 10;

/** One card of the Recent grid: a song to open by its path, or a separated song. */
export type RecentEntry = { kind: "song"; path: string } | { kind: "stem"; song: StemSong };

/** When a separated song was last used: opened, or else made. */
export const lastUsed = (song: StemSong): number => song.lastOpened ?? song.createdAtMs;

/**
 * The cards of the Recent grid (#275): the recent songs and the separated songs in one list, the
 * most recently used first, stopping at {@link RECENT_CARDS}. A song counts from when it was last
 * opened, saved or switched to (`openedAt`); a separated song from when it was last opened, or
 * else made. The songs keep their own order among themselves (the order of File › Open Recent).
 */
export function recentEntries(
  songs: readonly RecentFile[],
  stems: readonly StemSong[],
): RecentEntry[] {
  const sorted = [...stems].sort((a, b) => lastUsed(b) - lastUsed(a));
  const entries: RecentEntry[] = [];
  let song = 0;
  let stem = 0;
  while (entries.length < RECENT_CARDS && (song < songs.length || stem < sorted.length)) {
    const nextSong = songs[song];
    const nextStem = sorted[stem];
    // On a tie the song goes first.
    if (nextSong && (!nextStem || nextSong.openedAt >= lastUsed(nextStem))) {
      entries.push({ kind: "song", path: nextSong.path });
      song++;
    } else if (nextStem) {
      entries.push({ kind: "stem", song: nextStem });
      stem++;
    }
  }
  return entries;
}

/** A path with forward slashes and no trailing slash, lower-cased for Windows paths. */
function comparable(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(slashed) ? slashed.toLowerCase() : slashed;
}

/** Whether `path` is inside `folder` (a plain path-prefix match, separators and case aside). */
export function isInFolder(path: string, folder: string | null | undefined): boolean {
  if (!folder) return false;
  const root = comparable(folder);
  return root !== "" && comparable(path).startsWith(`${root}/`);
}
