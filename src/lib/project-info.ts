import { version } from "../../package.json";
import info from "./project-info.json";

/**
 * Smart Beat's public contact details and links. `project-info.json` is the single source:
 * `scripts/check-docs.mjs` fails `pnpm check` when a document or manifest uses another contact
 * address or repository URL.
 */
export const PROJECT = info;

export const CONTACT_MAILTO = `mailto:${PROJECT.email}`;

/** The project links the app opens (About dialog); each is allowed in the app's capability. */
export const PROJECT_LINKS = [
  PROJECT.repository,
  PROJECT.ownerProfile,
  CONTACT_MAILTO,
  `${PROJECT.repository}/blob/main/docs/stem-separation-spike.md`,
];

/**
 * Every page under the repository (the opener capability's glob, where `*` also matches `/`):
 * release notes may link to issues, pull requests and docs there, and only there.
 */
export const REPOSITORY_PAGES = `${PROJECT.repository}/*`;

/** The page that says what stem separation can and cannot do (Stem separation page, "Limits"). */
export const STEM_LIMITS_URL = PROJECT_LINKS[3]!;

/** The app version (package.json, the one canonical version; see docs/release.md). */
export const APP_VERSION = version;
