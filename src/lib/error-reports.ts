/**
 * What happens with a failed command besides the usage counter (#266, #267): it is remembered for a
 * bug report, and handed to crash reports while those are on. This module imports neither the Tauri
 * bridge nor the Sentry SDK: `crash-reports.ts` plugs itself in with {@link setCommandErrorSink}.
 */
import {
  areaOf,
  errorDetail,
  kindOf,
  type ErrorArea,
  type ErrorKindName,
} from "@/lib/error-counters";
import { sanitizeMessage } from "@/lib/sanitize-message";

/** Where in the core an error was made. */
export interface CoreLocation {
  filename: string;
  lineno: number;
  colno: number;
}

export interface CommandFailure {
  command: string;
  area: ErrorArea;
  kind: ErrorKindName;
  /** Already cleaned of names and paths; may be empty. */
  message: string;
  at?: CoreLocation;
  /** Made where the command was called, for its stack. */
  origin?: Error;
}

/** Sends one failure and returns the id of the report, or `undefined` when nothing was sent. */
export type CommandErrorSink = (failure: CommandFailure) => string | undefined;

/** Most command errors one run of the app reports: one broken device must not flood the project. */
export const MAX_COMMAND_REPORTS_PER_RUN = 10;
const MAX_RECENT = 8;

export interface RecentError {
  command: string;
  /** `<area>:<kind>`, as the usage counter has it. */
  error: string;
}

let sink: CommandErrorSink | null = null;
const seen = new Set<string>();
let sent = 0;
let lastEventId: string | undefined;
let recent: RecentError[] = [];

export function setCommandErrorSink(next: CommandErrorSink | null): void {
  sink = next;
}

/** Whether a failure would be reported: only then is the caller's stack worth taking. */
export function wantsCommandErrors(): boolean {
  return sink !== null && sent < MAX_COMMAND_REPORTS_PER_RUN;
}

/** `src-tauri/src/audio/mod.rs:76:5`, the `at` of a core error. */
function parseLocation(at: unknown): CoreLocation | undefined {
  const found = typeof at === "string" ? /^(src-tauri\/src\/[\w./-]+):(\d+):(\d+)$/.exec(at) : null;
  return found
    ? { filename: found[1]!, lineno: Number(found[2]), colno: Number(found[3]) }
    : undefined;
}

/** Stopping something is not a fault. */
const isCancellation = (message: string) => /cancel|stopped/i.test(message);

export function noteCommandError(command: string, error: unknown, origin?: Error): void {
  const detail = errorDetail(command, error);
  if (detail === null) return;
  recent = [...recent, { command, error: detail }].slice(-MAX_RECENT);
  if (!wantsCommandErrors()) return;
  const rejection = (typeof error === "object" && error !== null ? error : {}) as {
    message?: unknown;
    at?: unknown;
  };
  const raw = typeof rejection.message === "string" ? rejection.message : "";
  if (isCancellation(raw)) return;
  const failure: CommandFailure = {
    command,
    area: areaOf(command),
    kind: kindOf(error),
    message: sanitizeMessage(raw),
    at: parseLocation(rejection.at),
    origin,
  };
  const key = [command, failure.kind, String(rejection.at), failure.message].join("|");
  if (seen.has(key)) return;
  const id = sink?.(failure);
  if (id === undefined) return;
  seen.add(key);
  sent += 1;
  lastEventId = id;
}

/** The last few failed commands of this run, oldest first. */
export function recentErrors(): readonly RecentError[] {
  return recent;
}

/** The crash report id of the last command error that was sent, to find its stack trace. */
export function lastErrorEventId(): string | undefined {
  return lastEventId;
}

/** Tests only: a new run of the app. */
export function resetErrorReports(): void {
  sink = null;
  seen.clear();
  sent = 0;
  lastEventId = undefined;
  recent = [];
}
