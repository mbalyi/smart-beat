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

/** The title of the dialog itself: the last step has a heading with the same words in its body. */
const dialogTitle = () =>
  screen.getByRole("dialog").querySelector<HTMLElement>('[data-slot="dialog-title"]')!;

/** The elements an element is described by. */
const describers = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)!);

/** A report that is on its way until the test answers it, once for every Send. */
function renderHeld() {
  const answers: Array<(value: Submitted) => void> = [];
  const calls = mockTauri({
    installer_type: () => "dmg",
    submit_bug_report: () => new Promise<Submitted>((resolve) => answers.push(resolve)),
  });
  const onOpenChange = vi.fn();
  const view = renderWithProviders(<ReportBugDialog open onOpenChange={onOpenChange} />);
  const sent = () => calls.filter((call) => call.cmd === "submit_bug_report");
  return { ...view, answers, sent, onOpenChange };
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
    expect(screen.getByText(/Say what happened/).closest('[role="status"]')).not.toBeNull();
    await user.type(screen.getByLabelText("What happened"), "It is silent after unplugging.");
    expect(screen.getByRole("button", { name: "Review" })).toBeEnabled();
    await user.type(screen.getByLabelText("E-mail (optional)"), "nobody");
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
  });

  it("repeats that the report is public where a screen reader hears it on opening", () => {
    render();
    const warning = "Your report is public: anyone can read it on GitHub.";
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(new RegExp(warning));
    expect(screen.getByText(warning)).toHaveClass("sr-only");
  });

  it("shows the title picture above the stepper and names each step", async () => {
    const { user } = render();
    const expectPicture = () => {
      const logo = screen.getByTestId("report-bug-logo");
      expect(logo.tagName).toBe("IMG");
      expect(logo).toHaveAttribute("alt", "");
      expect(logo).toHaveAttribute("aria-hidden", "true");
      expect(dialogTitle()).toContainElement(logo);
      const stepper = screen.getByRole("list", { name: "Steps" });
      expect(logo.compareDocumentPosition(stepper) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };

    expectPicture();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Report a bug");

    await describeProblem(user);
    expectPicture();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Report a bug, step 2 of 3: review");

    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("link", { name: "View the issue" });
    expectPicture();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Thank you");
    const body = screen
      .getByRole("dialog")
      .querySelector<HTMLElement>('[data-slot="dialog-body"]')!;
    // Large words for the eye, hidden from readers: the title already says them.
    const thanks = within(body).getByText("Thank you");
    expect(thanks).not.toHaveClass("sr-only");
    expect(thanks).toHaveAttribute("aria-hidden", "true");
  });

  it("reads the number of the filed issue with the last title", async () => {
    const { user } = render();
    await describeProblem(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    const filed = await screen.findByText(/Filed as issue number 300\./);
    expect(filed.id).not.toBe("");
    expect(describers(dialogTitle())).toContain(filed);
    expect(dialogTitle()).toHaveAccessibleDescription(/Filed as issue number 300\./);
    await waitFor(() => expect(dialogTitle()).toHaveFocus());
  });

  it.each([
    ["Title", /required|\b5\b/i],
    ["What happened", /required|\b10\b/i],
  ])("marks %s as required and says so beside it", (label, words) => {
    render();
    const field = screen.getByLabelText(label);
    expect(field).toHaveAttribute("aria-required", "true");
    const hint = describers(field).find((node) => words.test(node.textContent ?? ""));
    expect(hint).toBeDefined();
    expect(hint).not.toHaveClass("sr-only");
  });

  it("leaves the optional fields optional", () => {
    render();
    for (const label of ["Steps to reproduce (optional)", "E-mail (optional)"]) {
      expect(screen.getByLabelText(label)).not.toHaveAttribute("aria-required", "true");
    }
    expect(screen.getByLabelText("E-mail (optional)")).toHaveAccessibleDescription(
      /Only if you want an answer by e-mail/,
    );
  });

  it("points the field that is wrong to what is wrong with it", async () => {
    const { user } = render();
    const title = screen.getByLabelText("Title");
    const happened = screen.getByLabelText("What happened");
    const email = screen.getByLabelText("E-mail (optional)");
    const regions = screen.getAllByRole("status");
    // Nothing is called wrong before the user has typed.
    for (const field of [title, happened, email]) {
      expect(field).not.toHaveAttribute("aria-invalid", "true");
    }

    await user.type(title, "No");
    const message = screen.getByText(/Give it a title/).closest<HTMLElement>('[role="status"]')!;
    // It was there before it had anything to say, so that what it then says is announced.
    expect(regions).toContain(message);
    expect(title).toHaveAttribute("aria-invalid", "true");
    expect(describers(title)).toContain(message);
    expect(happened).not.toHaveAccessibleDescription(/Give it a title/);

    await user.type(title, " sound at all");
    // The message moves on to the next field, which is not marked until something is typed there.
    expect(message).toHaveTextContent(/Say what happened/);
    expect(happened).not.toHaveAttribute("aria-invalid", "true");
    await user.type(happened, "It is");
    expect(message).toHaveTextContent(/Say what happened/);
    expect(title).not.toHaveAttribute("aria-invalid", "true");
    expect(describers(title)).not.toContain(message);
    expect(happened).toHaveAttribute("aria-invalid", "true");
    expect(describers(happened)).toContain(message);

    await user.type(happened, " silent after unplugging.");
    expect(message).toBeInTheDocument();
    expect(message.textContent).toBe("");
    expect(happened).not.toHaveAttribute("aria-invalid", "true");
    expect(describers(happened)).not.toContain(message);

    await user.type(email, "nobody");
    expect(message).toHaveTextContent(/e-mail address does not look right/);
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(describers(email)).toContain(message);
    // The hint of the field stays with it.
    expect(email).toHaveAccessibleDescription(/Only if you want an answer by e-mail/);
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

  it.each([
    ["rate-limited", "Try again later"],
    ["unavailable", "could not be sent"],
  ])("says again that a second try was %s", async (status, words) => {
    const { user, answers } = renderHeld();
    await describeProblem(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    answers[0]!({ status });
    const first = await screen.findByRole("alert");
    expect(first).toHaveTextContent(words);

    await user.click(screen.getByRole("button", { name: "Send" }));
    // The old outcome goes with the new try, or the same failure would not be announced.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    answers[1]!({ status });
    const second = await screen.findByRole("alert");
    expect(second).not.toBe(first);
    expect(second).toHaveTextContent(words);
    await waitFor(() => expect(second.parentElement).toHaveFocus());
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
    expect(
      screen.getByRole("heading", { name: "Report a bug, step 2 of 3: review" }),
    ).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Send" }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert.parentElement).toHaveFocus());
  });

  it("stays while the report is on its way", async () => {
    const { user, answers, onOpenChange } = renderHeld();
    await describeProblem(user);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    answers[0]!({ status: "sent", url: ISSUE, number: 300 });
    expect(await screen.findByRole("link", { name: "View the issue" })).toBeInTheDocument();
  });

  it("keeps the keyboard on Send while sending, says so, and sends once", async () => {
    const { user, sent } = renderHeld();
    await describeProblem(user);
    const send = screen.getByRole("button", { name: "Send" });
    const regions = screen.getAllByRole("status");
    await user.click(send);

    expect(send).toHaveFocus();
    // Not `disabled`, which would drop the focus to the page.
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(send).not.toBeDisabled();
    const said = screen.getByText("Sending your report…").closest<HTMLElement>('[role="status"]')!;
    expect(regions).toContain(said);
    expect(said).toHaveClass("sr-only");

    await user.click(send);
    await user.keyboard("{Enter}");
    expect(sent()).toHaveLength(1);
  });
});
