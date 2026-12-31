// What a report may hold and how it becomes an issue. The limits match `src-tauri/src/feedback.rs`
// and the dialog (`src/lib/feedback.ts`).

/** Far above the longest report the limits allow. */
export const MAX_BODY_BYTES = 40_000;

export const LIMITS = {
  minTitle: 5,
  maxTitle: 120,
  minDescription: 10,
  maxText: 4000,
  maxContact: 254,
  maxErrors: 10,
} as const;

const KINDS = ["bug", "idea", "other"] as const;
export type Kind = (typeof KINDS)[number];

/** Every diagnostic the app can attach, with what its value may look like. */
const DIAGNOSTICS: Record<string, { label: string; allowed: RegExp }> = {
  version: { label: "App version", allowed: /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,20})?$/ },
  os: { label: "Operating system", allowed: /^(macos|windows|linux)$/ },
  arch: { label: "Processor", allowed: /^(aarch64|x86_64)$/ },
  tauri: { label: "Tauri version", allowed: /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,20})?$/ },
  installer: { label: "Installed with", allowed: /^(dmg|windows|appimage|linux-pkg|dev)$/ },
  audioEngine: { label: "Audio engine", allowed: /^(alphatab|native)$/ },
  sentryEventId: { label: "Crash report id", allowed: /^[0-9a-f]{32}$/ },
};
/** One failed action: `<area>:<kind> (<command>)`. */
const ERROR_LINE = /^[a-z]{2,12}:[a-z-]{2,24} \([a-z][a-z0-9_]{0,63}\)$/;

export interface Report {
  kind: Kind;
  title: string;
  description: string;
  steps: string;
  contact?: string;
  details: [label: string, value: string][];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The text without control characters (new lines and tabs stay), trimmed. */
function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return (
    value
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      // Controls that turn text around, so it reads as something else.
      .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
      .trim()
  );
}

function within(value: unknown, min: number, max: number): string | null {
  const text = clean(value);
  const length = text === null ? -1 : [...text].length;
  return length >= min && length <= max ? text : null;
}

function details(raw: unknown): Report["details"] | null {
  if (!isObject(raw)) return null;
  const rows: Report["details"] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (key === "errors") {
      if (!Array.isArray(value) || value.length > LIMITS.maxErrors) return null;
      if (!value.every((line) => typeof line === "string" && ERROR_LINE.test(line))) return null;
      if (value.length > 0) rows.push(["Last failed actions", value.join(", ")]);
      continue;
    }
    const rule = Object.hasOwn(DIAGNOSTICS, key) ? DIAGNOSTICS[key] : undefined;
    if (!rule || typeof value !== "string" || !rule.allowed.test(value)) return null;
    rows.push([rule.label, value]);
  }
  return rows;
}

const FIELDS = new Set(["kind", "title", "description", "steps", "contact", "diagnostics"]);

/** The report, or `null` when anything about it is not as expected. */
export function parseReport(body: unknown): Report | null {
  if (!isObject(body) || Object.keys(body).some((key) => !FIELDS.has(key))) return null;
  const kind = KINDS.find((known) => known === body.kind);
  const title = within(body.title, LIMITS.minTitle, LIMITS.maxTitle);
  const description = within(body.description, LIMITS.minDescription, LIMITS.maxText);
  const steps = within(body.steps ?? "", 0, LIMITS.maxText);
  const rows = details(body.diagnostics ?? {});
  if (!kind || title === null || description === null || steps === null || !rows) return null;
  // Invisible characters alone are not a report.
  if (![title, description].every((text) => text.replace(/[\p{Cf}\s]/gu, ""))) return null;
  let contact: string | undefined;
  if (body.contact !== undefined) {
    const found = within(body.contact, 3, LIMITS.maxContact);
    if (found === null || !/^[^\s@]+@[^\s@]+$/.test(found)) return null;
    contact = found;
  }
  return { kind, title, description, steps, contact, details: rows };
}

/**
 * A title that notifies nobody and links nowhere: a zero-width space breaks `@name`, `#123`,
 * `://` and `www.`. It is also one line.
 */
export function neutralTitle(title: string): string {
  return title
    .replace(/\s+/g, " ")
    .replace(/@/g, "@\u200b")
    .replace(/#(?=\d)/g, "#\u200b")
    .replace(/\bGH-(?=\d)/gi, "GH\u200b-")
    .replace(/:\/\//g, ":\u200b//")
    .replace(/\bwww\./gi, "www\u200b.");
}

/**
 * The user's text as a code block: GitHub does not mention, link, or read Markdown or HTML in
 * one. The fence is longer than any run of backticks in the text, so the text cannot end it.
 */
export function quoted(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

export interface Issue {
  title: string;
  body: string;
  labels: string[];
}

const LABELS: Record<Kind, string[]> = {
  bug: ["user-report", "bug"],
  idea: ["user-report", "enhancement"],
  other: ["user-report"],
};

export function toIssue(report: Report): Issue {
  const sections = [
    "_Sent from the app (Help › Report a Bug). The text below is as the user typed it._",
    `### What happened\n\n${quoted(report.description)}`,
  ];
  if (report.steps) sections.push(`### Steps to reproduce\n\n${quoted(report.steps)}`);
  if (report.contact) sections.push(`### Contact\n\n${quoted(report.contact)}`);
  if (report.details.length > 0) {
    const rows = report.details.map(([label, value]) => `| ${label} | \`${value}\` |`);
    sections.push(
      [
        "<details>",
        "<summary>Diagnostics</summary>",
        "",
        "| Detail | Value |",
        "| --- | --- |",
        ...rows,
        "",
        "</details>",
      ].join("\n"),
    );
  }
  return {
    title: neutralTitle(report.title),
    body: sections.join("\n\n"),
    labels: LABELS[report.kind],
  };
}
