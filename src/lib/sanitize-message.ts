/**
 * Makes an error message safe to leave the computer (docs/crash-reports.md, #266). Names go (tabs,
 * stems, tracks, files, folders: the core puts them in quotes), and so do paths, URLs, e-mail and
 * IP addresses, ids and long tokens. A path inside Smart Beat's own folders is kept from that
 * folder down, with only the folder and file names Smart Beat itself makes.
 *
 * It errs on the side of removing: a lost word costs less than a sent file name.
 */

const MAX_INPUT = 2000;
export const MAX_MESSAGE = 300;

/** Extensions that say what a file is. The extension is kept, the name never. */
const USER_FILES =
  "gp|gp3|gp4|gp5|gpx|atex|sfz|mid|midi|musicxml|xml|mxl|mscz|mscx|tex|alphatex|capx|cap|sbstems|wav|mp3|flac|ogg|aiff|aif|m4a|mp4|pdf|nam|sf2|sf3|vst3|clap|component|png|jpg|jpeg|webp|zip|txt";
/** Also kept after a path: the app's own kinds of file. */
const ANY_FILE = `${USER_FILES}|json|onnx|gguf|bin|part|tmp|dll|so|dylib|exe|log`;

/** Folder and file names Smart Beat makes itself, so they say nothing about the user. */
const APP_NAMES = new Set(
  [
    "models",
    "muscriptor",
    "transkun",
    "umx-hq",
    "scnet",
    "htdemucs",
    "stems",
    "original",
    "samples",
    "files",
    "soundfonts",
    "kits",
    "library",
    "mixer",
    "cache",
    "plugins",
    "projects",
    "recordings",
    "logs",
    "Contents",
    "MacOS",
    "Resources",
    "index.json",
    "library.json",
    "soundfonts.json",
    "folders.json",
    "terms.json",
    "recent.json",
    "favourites.json",
    "cloud-folder.json",
    "settings.json",
    "usage.json",
    "crash-reports.json",
  ].map((name) => name.toLowerCase()),
);

/** The folders a path inside the app starts at: its data folder and where it is installed. */
const APP_ROOT = /^(?:com\.mbalyi\.smartbeat|smart ?beat(?:\.app)?)$/i;

/** Where an absolute path starts: a drive, a network share, the home folder or the root. */
const PATH_START = /(?<![\w<>.])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/(?=[^\s/]))/g;
/** What a path cannot run past. */
const PATH_STOP = /["”\n]|: |; | \(os error/;

function extensionOf(name: string): string {
  const found = new RegExp(`\\.(${ANY_FILE})$`, "i").exec(name);
  return found ? `.${found[1]!.toLowerCase()}` : "";
}

function safePath(path: string): string {
  const segments = path.split(/[\\/]+/).filter(Boolean);
  const root = segments.findIndex((segment) => APP_ROOT.test(segment));
  if (root === -1) return `<path>${extensionOf(segments.at(-1) ?? "")}`;
  const below = segments
    .slice(root + 1)
    .map((segment) =>
      APP_NAMES.has(segment.toLowerCase()) ? segment : `<name>${extensionOf(segment)}`,
    );
  return ["<app>", ...below].join("/");
}

/** Where the path that starts at the beginning of `text` ends. */
function pathLength(text: string): number {
  const stop = PATH_STOP.exec(text);
  const span = text.slice(0, stop ? stop.index : text.length);
  // Spaces belong to names, so the path ends at its last extension, if nothing path-like follows.
  const extensions = [
    ...span.matchAll(new RegExp(`\\.(?:${ANY_FILE})(?=$|[\\s,.;:)\\]'’])`, "gi")),
  ];
  const last = extensions.at(-1);
  if (last) {
    const end = last.index + last[0].length;
    if (!/[\\/]/.test(span.slice(end))) return end;
  }
  return span.replace(/[\s.,)]+$/, "").length;
}

function replacePaths(text: string): string {
  let out = "";
  let from = 0;
  for (const match of text.matchAll(PATH_START)) {
    if (match.index < from) continue;
    const length = Math.max(pathLength(text.slice(match.index)), match[0].length);
    out += text.slice(from, match.index) + safePath(text.slice(match.index, match.index + length));
    from = match.index + length;
  }
  return out + text.slice(from);
}

/** What an earlier pass left between quotes: the scrubber cleans a second time. */
const CLEANED = /^(?:<name>|<path>(?:\.\w+)?|<app>(?:\/(?:<name>(?:\.\w+)?|[\w.-]+))*)$/;

/**
 * “…” pairs by depth, as a name may have quotes of its own and a message may name two things. A
 * line whose quotes do not pair up goes from the first to the last.
 */
function replaceCurly(line: string, quoted: (content: string) => string): string {
  const all = () => line.replace(/“(.*)”/, (_, content: string) => `“${quoted(content)}”`);
  let depth = 0;
  let start = 0;
  let from = 0;
  let out = "";
  for (const mark of line.matchAll(/[“”]/g)) {
    if (mark[0] === "“") {
      if (depth++ === 0) start = mark.index;
    } else if (depth === 0) {
      return all();
    } else if (--depth === 0) {
      out += `${line.slice(from, start)}“${quoted(line.slice(start + 1, mark.index))}”`;
      from = mark.index + 1;
    }
  }
  return depth === 0 ? out + line.slice(from) : all();
}

/** A quoted part is a name (or a path): names are never sent. */
function replaceQuoted(text: string): string {
  const quoted = (content: string) => {
    if (CLEANED.test(content)) return content;
    return /^(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/)/.test(content) ? safePath(content) : "<name>";
  };
  return (
    text
      .replace(/^.*$/gm, (line) => replaceCurly(line, quoted))
      // \" inside is part of the value (serde writes strings that way).
      .replace(/"((?:\\.|[^"\\\n])*)"/g, (_, content: string) => `"${quoted(content)}"`)
      .replace(/`([^`\n]*)`/g, (_, content: string) => `\`${quoted(content)}\``)
      .replace(/‘(.*?)’(?![\p{L}\p{N}])/gu, (_, content: string) => `‘${quoted(content)}’`)
      .replace(
        /(?<![\p{L}\p{N}])'(?=\S)(.*?\S)'(?![\p{L}\p{N}])/gu,
        (_, content: string) => `'${quoted(content)}'`,
      )
  );
}

/**
 * A file name without quotes or folder: where it begins cannot be known (names have spaces and
 * brackets), so the whole clause goes, up to its last extension.
 */
function replaceBareFiles(text: string): string {
  // Not after a placeholder: `<path>.gp5` was already cleaned.
  const file = new RegExp(`(?<!<(?:path|name|file)>)\\.(${USER_FILES})(?![\\w-])`, "gi");
  return text
    .split(/(: |; )/)
    .map((clause) => {
      const last = [...clause.matchAll(file)].at(-1);
      if (!last) return clause;
      return `<file>.${last[1]!.toLowerCase()}${clause.slice(last.index + last[0].length)}`;
    })
    .join("");
}

export function sanitizeMessage(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw.slice(0, MAX_INPUT);
  text = replaceQuoted(text);
  text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>");
  text = text.replace(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g, "<email>");
  text = replacePaths(text);
  text = replaceBareFiles(text);
  // What is left with several separators, or a backslash, is a relative path.
  text = text.replace(/(?<![^\s(])[^\s<>]*(?:\\|\/[^\s/]*\/)[^\s<>]*/g, "<path>");
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>");
  text = text.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>");
  text = text.replace(/[A-Za-z0-9]{24,}/g, "<token>");
  text = text.replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE);
  // A last look: anything that still shows a user folder is not sent at all.
  return /(?:Users|home)[\\/]|\\/i.test(text) ? "" : text;
}
