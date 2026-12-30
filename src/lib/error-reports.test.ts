import {
  lastErrorEventId,
  MAX_COMMAND_REPORTS_PER_RUN,
  noteCommandError,
  recentErrors,
  resetErrorReports,
  setCommandErrorSink,
  wantsCommandErrors,
  type CommandFailure,
} from "@/lib/error-reports";

const failure = (message: string, at = "src-tauri/src/audio/mod.rs:76:5") => ({
  kind: "audio",
  message,
  at,
});

/** Reports on, with a sink that records what it is given. */
function sinking() {
  const sent: CommandFailure[] = [];
  setCommandErrorSink((report) => `id-${sent.push(report)}`);
  return sent;
}

beforeEach(resetErrorReports);

describe("command errors", () => {
  it("sends nothing while crash reports are off, but remembers the failure", () => {
    expect(wantsCommandErrors()).toBe(false);
    noteCommandError("audio_start", failure("no device"));
    expect(recentErrors()).toEqual([{ command: "audio_start", error: "audio:audio" }]);
    expect(lastErrorEventId()).toBeUndefined();
  });

  it("hands over the command, the cleaned message and the core's line", () => {
    const sent = sinking();
    noteCommandError("audio_start", failure("Cannot open /Users/jane/Jane Song.gp5"));
    expect(sent).toEqual([
      {
        command: "audio_start",
        area: "audio",
        kind: "audio",
        message: "Cannot open <path>.gp5",
        at: { filename: "src-tauri/src/audio/mod.rs", lineno: 76, colno: 5 },
        origin: undefined,
      },
    ]);
    expect(lastErrorEventId()).toBe("id-1");
  });

  it("reports the same failure once in a run", () => {
    const sent = sinking();
    for (let i = 0; i < 3; i += 1) noteCommandError("audio_start", failure("no device"));
    noteCommandError("audio_start", failure("no device", "src-tauri/src/audio/mod.rs:90:5"));
    noteCommandError("audio_stop", failure("no device"));
    expect(sent).toHaveLength(3);
  });

  it("stops at the cap of one run, also after the switch went off and on", () => {
    sinking();
    for (let i = 0; i < MAX_COMMAND_REPORTS_PER_RUN; i += 1) {
      noteCommandError("audio_start", failure(`device ${i}`));
    }
    setCommandErrorSink(null);
    const later = sinking();
    expect(wantsCommandErrors()).toBe(false);
    noteCommandError("audio_start", failure("another"));
    expect(later).toEqual([]);
  });

  it("does not count a report that was not sent", () => {
    setCommandErrorSink(() => undefined);
    noteCommandError("audio_start", failure("no device"));
    const sent = sinking();
    noteCommandError("audio_start", failure("no device"));
    expect(sent).toHaveLength(1);
  });

  it("leaves out what was only stopped, and commands that are never counted", () => {
    const sent = sinking();
    noteCommandError("stems_open", failure("cancelled"));
    noteCommandError("cloud_connect", failure("The sign-in was cancelled."));
    noteCommandError("track_event", failure("no"));
    expect(sent).toEqual([]);
  });

  it("copes with a rejection that is not a core error", () => {
    const sent = sinking();
    noteCommandError("export_pdf", "boom");
    expect(sent[0]).toMatchObject({ kind: "unknown", message: "", at: undefined });
  });

  it("ignores a core line that is not a source file of the app", () => {
    const sent = sinking();
    noteCommandError("audio_start", failure("x", "/Users/jane/x.rs:1:1"));
    expect(sent[0]?.at).toBeUndefined();
  });

  it("keeps only the last failures", () => {
    for (let i = 0; i < 20; i += 1) noteCommandError(`audio_${i}`, failure("x"));
    expect(recentErrors()).toHaveLength(8);
    expect(recentErrors().at(-1)?.command).toBe("audio_19");
  });
});
