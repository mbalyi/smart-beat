import { PROJECT } from "@/lib/project-info";

const REPOSITORY = new URL(PROJECT.repository);

/** Only `https:` addresses survive; anything else (`javascript:`, `data:`, relative) becomes "". */
export function safeUrl(url: string): string {
  try {
    return new URL(url).protocol === "https:" ? url : "";
  } catch {
    return "";
  }
}

/**
 * The normalised address when `url` is the repository or a page under it, the only places the
 * app is allowed to open from release notes (see the opener capability); otherwise null.
 */
export function repositoryLink(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== REPOSITORY.origin || parsed.username || parsed.password) return null;
  const base = REPOSITORY.pathname;
  if (parsed.pathname !== base && !parsed.pathname.startsWith(`${base}/`)) return null;
  // Normalised, so `..` cannot climb out of the repository before the capability check.
  return parsed.href;
}
