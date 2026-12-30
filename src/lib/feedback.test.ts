import { toast } from "sonner";

import { noteCommandError, resetErrorReports } from "@/lib/error-reports";
import {
  collectDiagnostics,
  draftProblem,
  EMPTY_DRAFT,
  issueBody,
  onBugReportRequest,
  reportableError,
  toReport,
} from "@/lib/feedback";
import { mockTauri } from "@/test/tauri";

const draft = {
  ...EMPTY_DRAFT,
  title: " No sound ",
  description: "Silent after unplugging.",
  contact: " me@example.com ",
};

beforeEach(resetErrorReports);

describe("feedback", () => {
  it("collects versions and the last failures, and never a message", async () => {
    mockTauri({ installer_type: () => "dmg" });
    noteCommandError("audio_start", { kind: "audio", message: "/Users/jane/Secret.gp5" });
    const items = await collectDiagnostics();
    expect(items.map((item) => item.key)).toEqual(
      expect.arrayContaining(["version", "os", "installer", "audioEngine", "errors"]),
    );
    expect(JSON.stringify(items)).not.toMatch(/jane|Secret/);
  });

  it("leaves out what cannot be read", async () => {
    mockTauri({
      app_info: () => {
        throw { kind: "io", message: "no" };
      },
      installer_type: () => "dmg",
    });
    const keys = (await collectDiagnostics()).map((item) => item.key);
    expect(keys).not.toContain("version");
    expect(keys).toContain("installer");
  });

  it("writes the issue from the text and the details that were kept", () => {
    const items = [
      { key: "version" as const, label: "App version", value: "1.4.0" },
      { key: "os" as const, label: "Operating system", value: "macos" },
    ];
    const report = toReport(draft, items, new Set(["os"]));
    expect(report).toMatchObject({ title: "No sound", contact: "me@example.com" });
    expect(issueBody(report, items)).toBe(
      "### What happened\n\nSilent after unplugging.\n\n### Contact\n\nme@example.com\n\n### Diagnostics\n\n- App version: 1.4.0",
    );
  });

  it("says what is still missing", () => {
    expect(draftProblem(EMPTY_DRAFT)).toMatch(/title/);
    expect(draftProblem({ ...draft, description: "x" })).toMatch(/what happened/i);
    expect(draftProblem({ ...draft, contact: "nobody" })).toMatch(/e-mail/);
    expect(draftProblem(draft)).toBeNull();
  });

  it("puts Report this problem on an error message, with the title only", () => {
    const show = vi.spyOn(toast, "error");
    const opened = vi.fn();
    const off = onBugReportRequest(opened);
    reportableError("A sound stopped working", { description: "Could not load Jane.nam" });
    const { action } = show.mock.calls[0]![1] as {
      action: { label: string; onClick: () => void };
    };
    expect(action.label).toBe("Report this problem");
    action.onClick();
    expect(opened).toHaveBeenCalledWith({ title: "A sound stopped working" });
    off();
    action.onClick();
    expect(opened).toHaveBeenCalledOnce();
    show.mockRestore();
  });
});
