/**
 * Bug reports and feedback (docs/feedback.md, #267): what the dialog collects and how the issue
 * reads. The limits and the layout of the issue match `src-tauri/src/feedback.rs` and the Worker
 * (`feedback/src/report.ts`).
 */
import { toast } from "sonner";

import { readAudioEnginePreference } from "@/lib/audio/engine-preference";
import { lastErrorEventId, recentErrors } from "@/lib/error-reports";
import {
  getAppInfo,
  getInstallerType,
  isTauri,
  type BugReport,
  type ReportKind,
} from "@/lib/tauri";

export const LIMITS = {
  minTitle: 5,
  maxTitle: 120,
  minDescription: 10,
  maxText: 4000,
  maxContact: 254,
  maxErrors: 10,
} as const;

export const REPORT_KINDS: ReadonlyArray<{ value: ReportKind; label: string }> = [
  { value: "bug", label: "Bug" },
  { value: "idea", label: "Idea" },
  { value: "other", label: "Other" },
];

export interface ReportDraft {
  kind: ReportKind;
  title: string;
  description: string;
  steps: string;
  contact: string;
}

export const EMPTY_DRAFT: ReportDraft = {
  kind: "bug",
  title: "",
  description: "",
  steps: "",
  contact: "",
};

/** Whether the user has typed anything, so closing would lose it. */
export function hasText(draft: ReportDraft): boolean {
  return [draft.title, draft.description, draft.steps, draft.contact].some((t) => t.trim() !== "");
}

/** What still keeps the draft from being sent, or `null` when nothing does. */
export function draftProblem(draft: ReportDraft): string | null {
  const length = (text: string) => [...text.trim()].length;
  if (length(draft.title) < LIMITS.minTitle) {
    return `Give it a title of at least ${LIMITS.minTitle} characters.`;
  }
  if (length(draft.description) < LIMITS.minDescription) {
    return `Say what happened in at least ${LIMITS.minDescription} characters.`;
  }
  const contact = draft.contact.trim();
  if (contact !== "" && !/^[^\s@]+@[^\s@]+$/.test(contact)) {
    return "The e-mail address does not look right. Fix it or leave it empty.";
  }
  return null;
}

/** The diagnostics the dialog offers, each as one line the user can keep or remove. */
export type DiagnosticKey =
  "version" | "os" | "arch" | "tauri" | "installer" | "audioEngine" | "errors" | "sentryEventId";

export interface DiagnosticItem {
  key: DiagnosticKey;
  label: string;
  value: string | string[];
}

/**
 * What can be attached: versions, the platform, the audio engine and the names of the last
 * failures. Never a file name or a path. A detail that cannot be read is left out.
 */
export async function collectDiagnostics(): Promise<DiagnosticItem[]> {
  const desktop = isTauri();
  const [info, installer] = await Promise.all([
    desktop ? getAppInfo().catch(() => null) : null,
    desktop ? getInstallerType().catch(() => null) : null,
  ]);
  const errors = recentErrors()
    .slice(-LIMITS.maxErrors)
    .map(({ error, command }) => `${error} (${command})`.slice(0, 100));
  const items: Array<[DiagnosticKey, string, string | string[] | null | undefined]> = [
    ["version", "App version", info?.version],
    ["os", "Operating system", info?.os],
    ["arch", "Processor", info?.arch],
    ["tauri", "Tauri version", info?.tauriVersion],
    ["installer", "Installed with", installer],
    ["audioEngine", "Audio engine", readAudioEnginePreference()],
    ["errors", "Last failed actions", errors.length > 0 ? errors : null],
    ["sentryEventId", "Crash report id", lastErrorEventId()],
  ];
  return items.flatMap(([key, label, value]) => (value ? [{ key, label, value }] : []));
}

/** The report as it is sent: the text, and only the diagnostics the user kept. */
export function toReport(
  draft: ReportDraft,
  items: readonly DiagnosticItem[],
  removed: ReadonlySet<DiagnosticKey>,
): BugReport {
  const contact = draft.contact.trim();
  return {
    kind: draft.kind,
    title: draft.title.trim(),
    description: draft.description.trim(),
    steps: draft.steps.trim(),
    ...(contact ? { contact } : {}),
    diagnostics: Object.fromEntries(
      items.filter((item) => !removed.has(item.key)).map((item) => [item.key, item.value]),
    ),
  };
}

/** The text of the issue: what the preview shows and what the browser page is filled with. */
export function issueBody(report: BugReport, items: readonly DiagnosticItem[]): string {
  const sections = [`### What happened\n\n${report.description}`];
  if (report.steps) sections.push(`### Steps to reproduce\n\n${report.steps}`);
  if (report.contact) sections.push(`### Contact\n\n${report.contact}`);
  const rows = items
    .filter((item) => report.diagnostics[item.key] !== undefined)
    .map((item) => `- ${item.label}: ${[item.value].flat().join(", ")}`);
  if (rows.length > 0) sections.push(`### Diagnostics\n\n${rows.join("\n")}`);
  return sections.join("\n\n");
}

/** What a button elsewhere in the app can start the report with. */
export type ReportPrefill = Partial<Pick<ReportDraft, "title" | "description">>;

type ReportRequest = (prefill: ReportPrefill) => void;
let open: ReportRequest | null = null;

/** The app says how to open the dialog; returns how to take that back. */
export function onBugReportRequest(handler: ReportRequest): () => void {
  open = handler;
  return () => {
    if (open === handler) open = null;
  };
}

/**
 * An error toast with "Report this problem", which opens the dialog with the title filled in. The
 * message of the error is not copied: it can name a file.
 */
export function reportableError(title: string, options: { description?: string } = {}): void {
  toast.error(title, {
    ...options,
    action: {
      label: "Report this problem",
      onClick: () => open?.({ title }),
    },
  });
}
