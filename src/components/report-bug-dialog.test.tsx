import { screen, waitFor, within } from "@testing-library/react";

import { ReportBugDialog } from "@/components/report-bug-dialog";
import { noteCommandError, resetErrorReports } from "@/lib/error-reports";
import { renderWithProviders } from "@/test/render";
import { mockTauri } from "@/test/tauri";

type Submitted = { status: string; url?: string; number?: number };

const ISSUE = "https://github.com/mbalyi/smart-beat/issues/300";

function render(answer: Submitted = { status: "sent", url: ISSUE, number: 300 }) {
  const calls = mockTauri({
    installer_type: () => "dmg",
    submit_bug_report: () => answer,
    open_bug_report_page: () => null,
  });
  const onOpenChange = vi.fn();
  const view = renderWithProviders(<ReportBugDialog open onOpenChange={onOpenChange} />);
  const sent = () => calls.filter((call) => call.cmd === "submit_bug_report");
  return { ...view, calls, sent, onOpenChange };
}

async function describeProblem(user: ReturnType<typeof render>["user"]) {
  await user.type(screen.getByLabelText("Title"), "No sound after unplugging");
  await user.type(screen.getByLabelText("What happened"), "Playback stays silent until restart.");
  await user.click(screen.getByRole("button", { name: "Review" }));
  await screen.findByRole("checkbox", { name: /App version/ });
}

beforeEach(resetErrorReports);

describe("Report a bug", () => {
  it("says that the report is public and where security problems go", () => {
    render();
    expect(screen.getByText("Your report is public:")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /write to/ })).toHaveAttribute(
      "href",
      expect.stringMatching(/^mailto:/),
    );
  });

  it("asks for a title and a description before the review", async () => {
    const { user } = render();
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
    await user.type(screen.getByLabelText("Title"), "No sound");
    expect(screen.getByRole("status")).toHaveTextContent(/Say what happened/);
    await user.type(screen.getByLabelText("What happened"), "It is silent after unplugging.");
    expect(screen.getByRole("button", { name: "Review" })).toBeEnabled();
    await user.type(screen.getByLabelText("E-mail (optional)"), "nobody");
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
  });

  it("sends nothing before Send, then only what was kept", async () => {
    noteCommandError("audio_start", { kind: "audio", message: "/Users/jane/Secret.gp5" });
    const { user, sent } = render();
    await describeProblem(user);
    expect(screen.getByRole("group", { name: "Issue text" })).toHaveTextContent(
      "audio:audio (audio_start)",
    );
    expect(sent()).toHaveLength(0);

    await user.click(screen.getByRole("checkbox", { name: /Installed with/ }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("link", { name: "View the issue" })).toHaveAttribute(
      "href",
      ISSUE,
    );

    expect(sent()).toHaveLength(1);
    const { report } = sent()[0]!.args as { report: Record<string, unknown> };
    expect(report).toMatchObject({
      kind: "bug",
      title: "No sound after unplugging",
      description: "Playback stays silent until restart.",
      steps: "",
      diagnostics: { errors: ["audio:audio (audio_start)"] },
    });
    expect(report.diagnostics).not.toHaveProperty("installer");
    expect(report).not.toHaveProperty("contact");
    expect(JSON.stringify(report)).not.toMatch(/jane|Secret/);
  });

  it("offers the browser when the report cannot be sent", async () => {
    const { user, calls } = render({ status: "unavailable" });
    await describeProblem(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await user.click(await screen.findByRole("button", { name: "Open in browser" }));
    await waitFor(() =>
      expect(calls.find((call) => call.cmd === "open_bug_report_page")?.args).toMatchObject({
        kind: "bug",
        title: "No sound after unplugging",
        body: expect.stringContaining("### What happened"),
      }),
    );
  });

  it("offers the browser after too many reports", async () => {
    const { user, calls } = render({ status: "rate-limited" });
    await describeProblem(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again later");
    await user.click(screen.getByRole("button", { name: "Open in browser" }));
    await waitFor(() =>
      expect(calls.find((call) => call.cmd === "open_bug_report_page")?.args).toMatchObject({
        kind: "bug",
        title: "No sound after unplugging",
        body: expect.stringContaining("### What happened"),
      }),
    );
  });

  it("closes at once when nothing was typed", async () => {
    const { user, onOpenChange } = render();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("asks before it throws away a typed report", async () => {
    const { user, onOpenChange } = render();
    await user.type(screen.getByLabelText("Title"), "Half a report");
    await user.keyboard("{Escape}");
    const ask = screen.getByRole("alertdialog", { name: "Discard your report?" });
    const keep = within(ask).getByRole("button", { name: "Keep writing" });
    // The keyboard is in the question, not still in the form behind it.
    await waitFor(() => expect(keep).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveFocus());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title")).toHaveValue("Half a report");

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("starts with what an error message filled in", () => {
    mockTauri();
    renderWithProviders(
      <ReportBugDialog
        open
        onOpenChange={vi.fn()}
        prefill={{ title: "A sound stopped working" }}
      />,
    );
    expect(screen.getByLabelText("Title")).toHaveValue("A sound stopped working");
  });

  it("closes without asking when only an error message filled it in", async () => {
    mockTauri();
    const onOpenChange = vi.fn();
    const { user } = renderWithProviders(
      <ReportBugDialog
        open
        onOpenChange={onOpenChange}
        prefill={{ title: "A sound stopped working" }}
      />,
    );
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("moves the keyboard to each new step and to a failure", async () => {
    const { user } = render({ status: "unavailable" });
    await describeProblem(user);
    expect(screen.getByRole("heading", { name: "Report a bug" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Send" }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert.parentElement).toHaveFocus());
  });

  it("stays while the report is on its way", async () => {
    let answer: (value: Submitted) => void = () => {};
    mockTauri({
      installer_type: () => "dmg",
      submit_bug_report: () => new Promise<Submitted>((resolve) => (answer = resolve)),
    });
    const onOpenChange = vi.fn();
    const { user } = renderWithProviders(<ReportBugDialog open onOpenChange={onOpenChange} />);
    await describeProblem(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    answer({ status: "sent", url: ISSUE, number: 300 });
    expect(await screen.findByRole("link", { name: "View the issue" })).toBeInTheDocument();
  });
});
