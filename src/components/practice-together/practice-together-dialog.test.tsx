import { screen, waitFor, within } from "@testing-library/react";

import { NO_SHARED_EDITING } from "@/hooks/use-shared-editing";
import { NO_SOURCE_SHARING } from "@/hooks/use-source-sync";
import { PracticeTogetherDialog } from "@/components/practice-together/practice-together-dialog";
import {
  SyncQualityBadge,
  TogetherButton,
  TogetherChip,
} from "@/components/practice-together/sync-quality";
import type { PracticeTogether } from "@/hooks/use-practice-together";
import { problem, type PeerInfo, type SessionState } from "@/lib/practice-together/session";
import { expectNoA11yViolations } from "@/test/axe";
import { renderWithProviders } from "@/test/render";

const session = (over: Partial<SessionState> = {}): SessionState => ({
  role: "host",
  phase: "synchronized",
  session: "abc",
  peerName: "Bass laptop",
  quality: { errorMs: 2.5, bucket: "excellent" },
  latency: { samples: 20, p50: 4, p95: 8, jitter: 1 },
  preset: "tight",
  leadMs: 250,
  problem: null,
  peer: { errorMs: 3.2, rtt: 4, driftMs: 1.4 },
  peers: [peerInfo()],
  ...over,
});

function peerInfo(over: Partial<PeerInfo> = {}): PeerInfo {
  return {
    id: "ann",
    name: "Bass laptop",
    phase: "synchronized",
    quality: { errorMs: 2.5, bucket: "excellent" },
    latency: { samples: 20, p50: 4, p95: 8, jitter: 1 },
    peer: { errorMs: 3.2, rtt: 4, driftMs: 1.4 },
    problem: null,
    transfer: null,
    ...over,
  };
}

function together(over: Partial<PracticeTogether> = {}): PracticeTogether {
  return {
    state: null,
    hostCode: null,
    approval: null,
    quality: "auto",
    name: "Mark",
    starting: false,
    error: null,
    internetAvailable: true,
    transfer: null,
    readOnly: false,
    edit: NO_SHARED_EDITING,
    sources: NO_SOURCE_SHARING,
    setName: vi.fn(),
    setQuality: vi.fn(),
    host: vi.fn(async () => {}),
    join: vi.fn(async () => {}),
    rejoin: vi.fn(async () => {}),
    leave: vi.fn(),
    syncTab: vi.fn(),
    kick: vi.fn(),
    ban: vi.fn(),
    intercept: vi.fn(() => false),
    approvalsWaiting: 0,
    lastSession: null,
    ...over,
  };
}

function renderDialog(t: PracticeTogether, onOpenChange = vi.fn()) {
  const utils = renderWithProviders(
    <PracticeTogetherDialog open onOpenChange={onOpenChange} together={t} />,
  );
  return { ...utils, onOpenChange };
}

describe("PracticeTogetherDialog: choosing", () => {
  it("starts hosting on the same network by default", async () => {
    const t = together();
    const { user } = renderDialog(t);
    expect(screen.getByRole("dialog", { name: "Practice together" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start a session" }));
    expect(t.host).toHaveBeenCalledExactlyOnceWith("lan");
  });

  it("hosts over the internet when that is chosen", async () => {
    const t = together();
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("radio", { name: "Over the internet" }));
    await user.click(screen.getByRole("button", { name: "Start a session" }));
    expect(t.host).toHaveBeenCalledExactlyOnceWith("internet");
  });

  it("does not offer the internet where it is not in the build, and says why", () => {
    renderDialog(together({ internetAvailable: false }));
    const internet = screen.getByRole("radio", { name: "Over the internet" });
    expect(internet).toBeDisabled();
    expect(internet).toHaveAccessibleDescription(/needs the online connection service/);
    expect(screen.getByText(/which this build does not include/)).toBeVisible();
  });

  it("offers the internet without a reason where it is in the build", () => {
    renderDialog(together({ internetAvailable: true }));
    expect(screen.getByRole("radio", { name: "Over the internet" })).toBeEnabled();
    expect(screen.queryByText(/which this build does not include/)).not.toBeInTheDocument();
  });

  it("starts on joining when it was opened to join, and says the tab comes from the host", () => {
    renderWithProviders(
      <PracticeTogetherDialog
        open
        onOpenChange={vi.fn()}
        together={together()}
        initialMode="join"
      />,
    );
    expect(screen.getByRole("radio", { name: "Join an existing session" })).toBeChecked();
    expect(screen.getByLabelText("Room code")).toBeInTheDocument();
    expect(screen.getByTestId("mode-hint")).toHaveTextContent("The tab comes from the host");
  });

  it("starts on a new session by default and says the tab is shared", () => {
    renderDialog(together());
    expect(screen.getByRole("radio", { name: "Start a new session" })).toBeChecked();
    expect(screen.queryByLabelText("Room code")).not.toBeInTheDocument();
    expect(screen.getByTestId("mode-hint")).toHaveTextContent("get this tab from you");
  });

  it("puts the logo in the header, the description above the stepper and no title text", () => {
    renderDialog(together());
    const dialog = screen.getByRole("dialog", { name: "Practice together" });
    expect(within(dialog).getByTestId("together-logo")).toHaveAttribute("aria-hidden", "true");
    // The title is only the logo: its text is for screen readers, and no other heading repeats it.
    const title = within(dialog).getByRole("heading", { name: "Practice together" });
    expect(within(title).getByText("Practice together")).toHaveClass("sr-only");
    expect(within(dialog).getAllByRole("heading")).toHaveLength(1);
    const description = within(dialog).getByText(/Play the same tab with someone else/);
    const stepper = within(dialog).getByRole("list");
    expect(description.compareDocumentPosition(stepper)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows the feature picture at the top of the content, not pinned to the bottom", () => {
    renderDialog(together());
    const hero = document.querySelector("[data-hero='practice-together']");
    expect(hero).toHaveClass("float-right");
    expect(hero?.getAttribute("src")).toContain("practice-together");
  });

  it("joins with a typed code", async () => {
    const t = together();
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("radio", { name: "Join an existing session" }));
    const join = screen.getByRole("button", { name: "Join the session" });
    expect(join).toBeDisabled();
    await user.type(screen.getByLabelText("Room code"), "abcd-efgh-jkmn-pqrs-tvwx");
    await user.click(join);
    expect(t.join).toHaveBeenCalledExactlyOnceWith("lan", "ABCD-EFGH-JKMN-PQRS-TVWX", "practice");
  });

  it("remembers the name as it is typed", async () => {
    const t = together({ name: "" });
    const { user } = renderDialog(t);
    await user.type(screen.getByLabelText("Your name"), "M");
    expect(t.setName).toHaveBeenCalledWith("M");
  });

  it("shows a failure to connect", () => {
    renderDialog(together({ error: "Could not reach the host (timed out)." }));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the host");
  });

  it("explains why a finished session ended", () => {
    renderDialog(
      together({ state: session({ phase: "failed", problem: { ...problem("declined") } }) }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The host did not let you in.");
    expect(screen.getByRole("button", { name: "Start a session" })).toBeInTheDocument();
  });

  it("closes from the footer", async () => {
    const { user, onOpenChange } = renderDialog(together());
    await user.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("has no accessibility violations", async () => {
    renderDialog(together());
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("PracticeTogetherDialog: the room code (#270)", () => {
  async function joining(t: PracticeTogether, kind?: "Over the internet") {
    const view = renderDialog(t);
    await view.user.click(screen.getByRole("radio", { name: "Join an existing session" }));
    if (kind) await view.user.click(screen.getByRole("radio", { name: kind }));
    const field = screen.getByLabelText<HTMLInputElement>("Room code");
    return { ...view, field, join: screen.getByRole("button", { name: "Join the session" }) };
  }

  it("puts a hyphen after every 4 characters as a code is typed, none at the end", async () => {
    const { user, field } = await joining(together());
    await user.type(field, "abcd");
    expect(field).toHaveValue("ABCD");
    await user.type(field, "e");
    expect(field).toHaveValue("ABCD-E");
    await user.type(field, "fghjkmnpqrstvwx");
    expect(field).toHaveValue("ABCD-EFGH-JKMN-PQRS-TVWX");
  });

  it("joins over the internet with a code typed without hyphens, sent grouped", async () => {
    const t = together();
    const { user, field, join } = await joining(t, "Over the internet");
    await user.type(field, "abcdefgh");
    expect(field).toHaveValue("ABCD-EFGH");
    await user.click(join);
    expect(t.join).toHaveBeenCalledExactlyOnceWith("internet", "ABCD-EFGH", "practice");
    expect(screen.queryByTestId("code-problem")).toBeNull();
  });

  it("groups a pasted code, with spaces, lower case or the dashes of chat apps", async () => {
    const t = together();
    const { user, field, join } = await joining(t);
    await user.click(field);
    await user.paste("abcd efgh\u2013jkmn\u2014pqrs tvwx");
    expect(field).toHaveValue("ABCD-EFGH-JKMN-PQRS-TVWX");
    await user.click(join);
    expect(t.join).toHaveBeenCalledExactlyOnceWith("lan", "ABCD-EFGH-JKMN-PQRS-TVWX", "practice");
  });

  it("keeps an already hyphenated code as it is", async () => {
    const { user, field } = await joining(together(), "Over the internet");
    await user.type(field, "ABCD-EFGH");
    expect(field).toHaveValue("ABCD-EFGH");
  });

  it("keeps the caret after the same character when typing in the middle", async () => {
    const { user, field } = await joining(together(), "Over the internet");
    await user.type(field, "abcdfgh");
    expect(field).toHaveValue("ABCD-FGH");
    // Between D and the hyphen: E pushes the rest along, and the caret stays right after E.
    await user.type(field, "e", { initialSelectionStart: 4, initialSelectionEnd: 4 });
    expect(field).toHaveValue("ABCD-EFGH");
    expect(field.selectionStart).toBe(6);
  });

  it("deletes the character before a hyphen when Backspace is pressed right after it", async () => {
    const { user, field } = await joining(together(), "Over the internet");
    await user.type(field, "abcdefgh");
    field.setSelectionRange(5, 5);
    await user.keyboard("{Backspace}");
    expect(field).toHaveValue("ABCE-FGH");
    expect(field.selectionStart).toBe(3);
    await user.keyboard("{Backspace}");
    expect(field).toHaveValue("ABEF-GH");
  });

  it("does not join with a code of the wrong length, and says so next to the field", async () => {
    const t = together();
    const { user, field, join } = await joining(t, "Over the internet");
    await user.type(field, "abcdefg");
    await user.click(join);
    expect(t.join).not.toHaveBeenCalled();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "Over the internet codes have 8 letters and digits; this one has 7.",
    );
    expect(field).toHaveAccessibleDescription(alert.textContent!);
    expect(field).toBeInvalid();
    expect(screen.queryByRole("button", { name: /Switch to/ })).toBeNull();
    // Fixing the code takes the message away.
    await user.type(field, "h");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers to switch when an internet code is typed on the same network, without switching", async () => {
    const t = together();
    const { user, field, join } = await joining(t);
    await user.type(field, "abcdefgh");
    await user.click(join);
    expect(t.join).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This looks like an Over the internet code",
    );
    expect(screen.getByRole("radio", { name: "Same network" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Switch to Over the internet" }));
    expect(screen.getByRole("radio", { name: "Over the internet" })).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(join);
    expect(t.join).toHaveBeenCalledExactlyOnceWith("internet", "ABCD-EFGH", "practice");
  });

  it("offers to switch back to the same network for a 20-character code", async () => {
    const t = together();
    const { user, field, join } = await joining(t, "Over the internet");
    await user.type(field, "abcdefghjkmnpqrstvwx");
    await user.click(join);
    expect(t.join).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Switch to Same network" }));
    expect(screen.getByRole("radio", { name: "Same network" })).toBeChecked();
  });

  it("does not offer the internet when this build cannot use it", async () => {
    const { user, field, join } = await joining(together({ internetAvailable: false }));
    await user.type(field, "abcdefgh");
    await user.click(join);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This looks like an Over the internet code",
    );
    expect(screen.queryByRole("button", { name: /Switch to/ })).toBeNull();
  });

  it("has no accessibility violations while it shows a problem", async () => {
    const { user, field, join } = await joining(together());
    await user.type(field, "abcdefgh");
    await user.click(join);
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("PracticeTogetherDialog: connecting", () => {
  const hosting = (over: Partial<PracticeTogether> = {}) =>
    together({
      state: session({
        phase: "waiting",
        peerName: null,
        peer: null,
        quality: { errorMs: Infinity, bucket: "none" },
      }),
      hostCode: { kind: "lan", code: "ABCD-EFGH-JKMN-PQRS-TVWX", address: "192.168.1.5:5000" },
      ...over,
    });

  it("shows the code to give out, and waits", () => {
    renderDialog(hosting());
    expect(screen.getByTestId("room-code")).toHaveTextContent("ABCD-EFGH-JKMN-PQRS-TVWX");
    expect(screen.getByText(/Listening on 192\.168\.1\.5:5000/)).toBeInTheDocument();
    expect(screen.getByText(/Waiting for the other players…/)).toBeInTheDocument();
  });

  it("lists the codes for the host's other networks, each with its own copy button", async () => {
    const cable = {
      name: "en5",
      kind: "link-local" as const,
      address: "169.254.3.4:5000",
      code: "1111-2222-3333-4444-5555",
    };
    const vpn = {
      name: "utun3",
      kind: "other" as const,
      address: "100.64.0.7:5000",
      code: "6666-7777-8888-9999-AAAA",
    };
    const { user } = renderDialog(
      hosting({
        hostCode: {
          kind: "lan",
          code: "ABCD-EFGH-JKMN-PQRS-TVWX",
          address: "192.168.1.5:5000",
          others: [cable, vpn],
        },
      }),
    );
    const list = screen.getByRole("region", { name: "Other networks" });
    const rows = within(list).getAllByTestId("other-network");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Direct link · en5 · 169.254.3.4:5000");
    expect(rows[0]).toHaveTextContent(cable.code);
    expect(rows[1]).toHaveTextContent("Network · utun3");
    await user.click(within(rows[0]!).getByRole("button", { name: "Copy the en5 code" }));
    expect(await navigator.clipboard.readText()).toBe(cable.code);
    expect(
      await within(rows[0]!).findByRole("button", { name: "Copied the en5 code" }),
    ).toBeInTheDocument();
    // The main code's own button is untouched.
    expect(
      within(screen.getByTestId("room-code-row")).getByRole("button", { name: "Copy" }),
    ).toBeInTheDocument();
  });

  it("shows no other networks for a host on one network", () => {
    const first = renderDialog(
      hosting({ hostCode: { kind: "lan", code: "C", address: "a", others: [] } }),
    );
    expect(screen.queryByTestId("other-networks")).not.toBeInTheDocument();
    first.unmount();
    renderDialog(hosting());
    expect(screen.queryByTestId("other-networks")).not.toBeInTheDocument();
  });

  it("has no accessibility violations with other networks listed", async () => {
    renderDialog(
      hosting({
        hostCode: {
          kind: "lan",
          code: "ABCD-EFGH-JKMN-PQRS-TVWX",
          address: "192.168.1.5:5000",
          others: [
            {
              name: "Ethernet",
              kind: "cable",
              address: "10.0.0.2:5000",
              code: "1111-2222-3333-4444-5555",
            },
          ],
        },
      }),
    );
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });

  it("puts the copy button on the same row as the code, as an icon with a name", async () => {
    const { user } = renderDialog(hosting());
    const row = screen.getByTestId("room-code-row");
    const code = within(row).getByTestId("room-code");
    const copy = within(row).getByRole("button", { name: "Copy" });
    expect(row).toContainElement(copy);
    // An icon only: no visible text, and the code is not pushed to its own line.
    expect(copy).toHaveTextContent("");
    expect(row).toHaveClass("flex", "items-center");
    expect(row).not.toHaveClass("flex-wrap");
    expect(code).toHaveClass("min-w-0", "break-all");
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("says how many more are waiting to be let in", () => {
    renderDialog(
      hosting({
        state: session({ phase: "approving", peerName: "Drummer", peer: null }),
        approval: { name: "Drummer", answer: vi.fn() },
        approvalsWaiting: 2,
      }),
    );
    expect(screen.getByRole("alertdialog", { name: "Let this player in?" })).toHaveTextContent(
      "2 more are waiting",
    );
  });

  it("asks the host before letting anyone in", async () => {
    const answer = vi.fn();
    const { user } = renderDialog(
      hosting({
        state: session({ phase: "approving", peerName: "Drummer", peer: null }),
        approval: { name: "Drummer", answer },
      }),
    );
    const card = screen.getByRole("alertdialog", { name: "Let this player in?" });
    expect(within(card).getByText("Drummer")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Let in" }));
    await user.click(within(card).getByRole("button", { name: "Decline" }));
    expect(answer.mock.calls).toEqual([[true], [false]]);
  });

  it("shows a guest it is connecting", () => {
    renderDialog(
      together({
        state: session({ role: "guest", phase: "syncing", peerName: "Host", peer: null }),
      }),
    );
    expect(screen.getByText("Connected to Host. Matching the clocks…")).toBeInTheDocument();
  });

  it("cancels the session", async () => {
    const t = hosting();
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("button", { name: "Cancel session" }));
    expect(t.leave).toHaveBeenCalled();
  });

  it("has no accessibility violations", async () => {
    renderDialog(hosting({ approval: { name: "Drummer", answer: vi.fn() } }));
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("PracticeTogetherDialog: playing together", () => {
  it("shows the sync quality of the player", () => {
    renderDialog(together({ state: session() }));
    expect(screen.getByTestId("peer-other")).toHaveTextContent("Bass laptop");
    expect(screen.getByTestId("peer-other")).toHaveTextContent("±3.2 ms");
    expect(screen.getByTestId("peer-other")).toHaveTextContent("Excellent");
    expect(screen.getByText("250 ms")).toBeInTheDocument();
  });

  it("tells a guest that Play starts everyone and the settings follow the host", () => {
    renderDialog(together({ state: session({ role: "guest" }) }));
    expect(screen.getByText(/the host starts everyone at the same moment/)).toBeInTheDocument();
    expect(screen.getByTestId("peer-you")).toHaveTextContent("±2.5 ms");
  });

  it("changes the audio quality", async () => {
    const t = together({ state: session() });
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("combobox", { name: "Audio quality" }));
    await user.click(await screen.findByRole("option", { name: "Safe" }));
    expect(t.setQuality).toHaveBeenCalledWith("safe");
    expect(screen.getByText(/Now using Tight/)).toBeInTheDocument();
  });

  it("shows a warning about the connection", () => {
    renderDialog(together({ state: session({ problem: problem("poor") }) }));
    expect(screen.getByRole("alert")).toHaveTextContent("too unsteady");
  });

  it("lets the host send its tab again with Sync tab, and shows it is on its way", async () => {
    const t = together({ state: session() });
    const { user, rerender } = renderDialog(t);
    await user.click(screen.getByRole("button", { name: "Sync tab" }));
    expect(t.syncTab).toHaveBeenCalledTimes(1);
    // While the tab is on its way the button waits, and the progress shows.
    rerender(
      <PracticeTogetherDialog
        open
        onOpenChange={vi.fn()}
        together={{
          ...t,
          transfer: { direction: "send", name: "Smoke", done: 1, total: 4 },
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "Sync tab" })).toBeDisabled();
    expect(screen.getByTestId("tab-transfer")).toBeInTheDocument();
  });

  it("does not offer Sync tab to a guest", () => {
    renderDialog(together({ state: session({ role: "guest" }) }));
    expect(screen.queryByRole("button", { name: "Sync tab" })).toBeNull();
  });

  it("leaves the session", async () => {
    const t = together({ state: session() });
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("button", { name: "Leave session" }));
    expect(t.leave).toHaveBeenCalled();
  });

  it("has no accessibility violations", async () => {
    renderDialog(together({ state: session({ problem: problem("poor") }) }));
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("PracticeTogetherDialog: a session in another tab", () => {
  it("offers the host to add this tab, and counts the tabs in the session", async () => {
    const addToSession = vi.fn(async () => {});
    const { user } = renderDialog(
      together({ elsewhere: { role: "host", tabs: 2, here: false }, addToSession }),
    );
    const card = screen.getByTestId("live-elsewhere");
    expect(card).toHaveTextContent("A session is running in another tab");
    expect(card).toHaveTextContent("2 tabs in it");
    await user.click(screen.getByRole("button", { name: "Add this tab to the session" }));
    expect(addToSession).toHaveBeenCalledTimes(1);
    // Starting a new one is still possible (it ends the running one).
    expect(screen.getByRole("button", { name: "Start a session" })).toBeEnabled();
  });

  it("only tells a guest, who follows the host without asking", () => {
    renderDialog(together({ elsewhere: { role: "guest", tabs: 1, here: true } }));
    expect(screen.getByTestId("live-elsewhere")).toHaveTextContent(
      "You are in a session in another tab",
    );
    expect(screen.queryByRole("button", { name: "Add this tab to the session" })).toBeNull();
  });

  it("shows nothing about other tabs when there is no session elsewhere", () => {
    renderDialog(together({ elsewhere: null }));
    expect(screen.queryByTestId("live-elsewhere")).toBeNull();
  });

  it("says how many tabs are in the session on the session page", () => {
    renderDialog(together({ state: session(), tabsInSession: 3 }));
    expect(screen.getByTestId("tabs-in-session")).toHaveTextContent("3 tabs are in this session");
  });

  it("does not say so for a session of one tab", () => {
    renderDialog(together({ state: session(), tabsInSession: 1 }));
    expect(screen.queryByTestId("tabs-in-session")).toBeNull();
  });

  it("does not offer to rejoin while the guest is still in a session in another tab", () => {
    const last = { kind: "lan" as const, code: "ABCD-EFGH-JKMN-PQRS-TVWX", host: "Drummer", at: 1 };
    renderDialog(
      together({ lastSession: last, elsewhere: { role: "guest", tabs: 2, here: false } }),
    );
    expect(screen.queryByTestId("rejoin")).toBeNull();
  });

  it("asks before it ends the running session, also when Enter is pressed in the name field", async () => {
    const t = together({ elsewhere: { role: "host", tabs: 2, here: false } });
    const { user } = renderDialog(t);
    await user.type(screen.getByLabelText("Your name"), "{Enter}");
    expect(t.host).not.toHaveBeenCalled();
    expect(screen.getByTestId("confirm-end")).toHaveTextContent("ends the session");
    await user.click(screen.getByRole("button", { name: "End the running session and continue" }));
    expect(t.host).toHaveBeenCalledOnce();
  });

  it("does not ask when no session is running elsewhere", async () => {
    const t = together({ elsewhere: null });
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("button", { name: "Start a session" }));
    expect(t.host).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("confirm-end")).toBeNull();
  });

  it("says why adding the tab failed, and keeps the button where the focus is", async () => {
    const addToSession = vi.fn(async () => {
      throw new Error("This tab could not be added to the session. Try again in a moment.");
    });
    const { user } = renderDialog(
      together({ elsewhere: { role: "host", tabs: 2, here: false }, addToSession }),
    );
    const add = screen.getByRole("button", { name: "Add this tab to the session" });
    await user.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be added");
    expect(add).toBeEnabled();
  });

  it("has only one primary action: adding the tab is not it", () => {
    renderDialog(together({ elsewhere: { role: "host", tabs: 2, here: false } }));
    const add = screen.getByRole("button", { name: "Add this tab to the session" });
    expect(add.className).toContain("border");
    expect(screen.getByRole("button", { name: "Start a session" }).className).toContain(
      "bg-primary",
    );
  });

  it("tells a guest that the host chooses which tab plays", () => {
    renderDialog(together({ state: session({ role: "guest" }), tabsInSession: 2 }));
    expect(screen.getByTestId("tabs-in-session")).toHaveTextContent("The host chooses which one");
    expect(screen.getByTestId("tabs-in-session")).not.toHaveTextContent("The one you show");
  });

  it("has no accessibility violations with the card", async () => {
    renderDialog(together({ elsewhere: { role: "host", tabs: 2, here: false } }));
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("PracticeTogetherDialog: several players", () => {
  const crowd = () =>
    session({
      peerName: "Ann and Bob",
      peers: [
        peerInfo({ id: "ann", name: "Ann" }),
        peerInfo({ id: "bob", name: "Bob", peer: { errorMs: 12, rtt: 9, driftMs: 3 } }),
        peerInfo({ id: "cy", name: "Cy", phase: "reconnecting", peer: null }),
      ],
    });

  it("lists every guest with its own sync quality and counts the players", () => {
    renderDialog(together({ state: crowd() }));
    const rows = screen.getAllByTestId("peer-other");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Ann");
    expect(rows[0]).toHaveTextContent("±3.2 ms");
    expect(rows[1]).toHaveTextContent("±12 ms");
    expect(rows[1]).toHaveTextContent("Good");
    expect(rows[2]).toHaveTextContent("Connection lost: can rejoin");
    expect(screen.getByText("4 of 10 players")).toBeInTheDocument();
    expect(screen.getByText(/all of you start together/)).toBeInTheDocument();
  });

  const editing = (allowEveryone = false) => ({
    ...NO_SHARED_EDITING,
    live: true,
    allowEveryone,
    setAllowEveryone: vi.fn(),
    setSeatCanEdit: vi.fn(),
    guests: [
      { id: "ann", name: "Ann", live: true, canEdit: false, granted: false },
      { id: "bob", name: "Bob", live: true, canEdit: true, granted: true },
    ],
  });

  it("shows View or Edit for each player, and sets one player's access (#271)", async () => {
    const edit = editing();
    const { user } = renderDialog(together({ state: crowd(), edit }));
    expect(screen.getByRole("radio", { name: "Ann can view" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "Bob can edit" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // Cy's app does not edit along: no control.
    expect(screen.queryByRole("group", { name: "Edit access for Cy" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Ann can edit" }));
    expect(edit.setSeatCanEdit).toHaveBeenCalledExactlyOnceWith("ann", true);
    const everyone = screen.getByRole("switch", { name: "Allow everyone to edit" });
    expect(everyone).not.toBeChecked();
    await user.click(everyone);
    expect(edit.setAllowEveryone).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("shows every player as Edit, locked, while Allow everyone is on (#271)", () => {
    renderDialog(together({ state: crowd(), edit: editing(true) }));
    const ann = screen.getByRole("radio", { name: "Ann can edit" });
    expect(ann).toHaveAttribute("aria-checked", "true");
    expect(ann).toBeDisabled();
  });

  it("shows a player's request for edit access with Allow and Deny (#274)", async () => {
    const edit = { ...editing(), requests: [{ id: "ann", name: "Ann" }], answerRequest: vi.fn() };
    const { user } = renderDialog(together({ state: crowd(), edit }));
    const rows = screen.getAllByTestId("peer-other");
    expect(within(rows[0]!).getByTestId("edit-request")).toHaveTextContent("Wants to edit");
    expect(within(rows[1]!).queryByTestId("edit-request")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Allow Ann to edit" }));
    expect(edit.answerRequest).toHaveBeenCalledExactlyOnceWith("ann", true);
    await user.click(screen.getByRole("button", { name: "Deny Ann" }));
    expect(edit.answerRequest).toHaveBeenLastCalledWith("ann", false);
  });

  it("asks before it kicks, tells what it means, and kicks on confirm", async () => {
    const t = together({ state: crowd() });
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("button", { name: "Kick Bob" }));
    const card = screen.getByRole("alertdialog", { name: "Kick Bob?" });
    expect(card).toHaveTextContent("They can join again with the code.");
    expect(t.kick).not.toHaveBeenCalled();
    await user.click(within(card).getByRole("button", { name: "Kick Bob" }));
    expect(t.kick).toHaveBeenCalledExactlyOnceWith("bob");
    expect(t.ban).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog", { name: "Kick Bob?" })).not.toBeInTheDocument();
  });

  it("asks before it bans, tells it is for good, and bans on confirm", async () => {
    const t = together({ state: crowd() });
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("button", { name: "Ban Ann" }));
    const card = screen.getByRole("alertdialog", { name: "Ban Ann?" });
    expect(card).toHaveTextContent("cannot join again, even with the code");
    await user.click(within(card).getByRole("button", { name: "Ban Ann" }));
    expect(t.ban).toHaveBeenCalledExactlyOnceWith("ann");
    expect(t.kick).not.toHaveBeenCalled();
  });

  it("does nothing when the host thinks again", async () => {
    const t = together({ state: crowd() });
    const { user } = renderDialog(t);
    await user.click(screen.getByRole("button", { name: "Ban Cy" }));
    await user.click(
      within(screen.getByRole("alertdialog", { name: "Ban Cy?" })).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(screen.queryByRole("alertdialog", { name: "Ban Cy?" })).not.toBeInTheDocument();
    expect(t.ban).not.toHaveBeenCalled();
  });

  it("lets a guest in from the session page too, while others are playing", async () => {
    const answer = vi.fn();
    const { user } = renderDialog(together({ state: crowd(), approval: { name: "Dee", answer } }));
    await user.click(
      within(screen.getByRole("alertdialog", { name: "Let this player in?" })).getByRole("button", {
        name: "Let in",
      }),
    );
    expect(answer).toHaveBeenCalledWith(true);
  });

  it("says when everyone has left, and when no new player can join", () => {
    renderDialog(
      together({
        state: session({ peers: [], peerName: null, phase: "reconnecting", listening: false }),
        hostCode: { kind: "lan", code: "ABCD-EFGH-JKMN-PQRS-TVWX" },
      }),
    );
    expect(screen.getByText(/Everyone has left/)).toBeInTheDocument();
    expect(screen.getByText(/New players can no longer join/)).toBeInTheDocument();
  });

  it("does not show kick and ban to a guest", () => {
    renderDialog(together({ state: session({ role: "guest", peers: undefined }) }));
    expect(screen.queryByRole("button", { name: /^Kick/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Ban/ })).not.toBeInTheDocument();
  });

  it("has no accessibility violations with a crowd and a question open", async () => {
    const { user } = renderDialog(together({ state: crowd() }));
    await user.click(screen.getByRole("button", { name: "Kick Bob" }));
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("PracticeTogetherDialog: coming back", () => {
  const last = { kind: "lan" as const, code: "ABCD-EFGH-JKMN-PQRS-TVWX", host: "Drummer", at: 1 };

  it("offers to rejoin the session this guest was in", async () => {
    const t = together({ lastSession: last });
    const { user } = renderDialog(t);
    const row = screen.getByTestId("rejoin");
    expect(row).toHaveTextContent("You were in Drummer's session.");
    await user.click(within(row).getByRole("button", { name: "Rejoin" }));
    expect(t.rejoin).toHaveBeenCalledOnce();
  });

  it("offers it after a dropped connection ended the session, with the reason", async () => {
    const t = together({
      lastSession: last,
      state: session({
        role: "guest",
        phase: "failed",
        peers: undefined,
        problem: { ...problem("dropped"), fatal: true },
      }),
    });
    const { user } = renderDialog(t);
    expect(screen.getByRole("alert")).toHaveTextContent("The connection dropped");
    await user.click(screen.getByRole("button", { name: "Rejoin" }));
    expect(t.rejoin).toHaveBeenCalled();
  });

  it("offers it after being kicked, and says the guest may come back", () => {
    renderDialog(
      together({
        lastSession: last,
        state: session({
          role: "guest",
          phase: "closed",
          peers: undefined,
          problem: { ...problem("kicked"), fatal: true },
        }),
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("You can join again with the code");
    expect(screen.getByRole("button", { name: "Rejoin" })).toBeEnabled();
  });

  it("says a ban is for good, and offers nothing to rejoin", () => {
    renderDialog(
      together({
        lastSession: null,
        state: session({
          role: "guest",
          phase: "closed",
          peers: undefined,
          problem: { ...problem("banned"), fatal: true },
        }),
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("blocked you from this session");
    expect(screen.queryByRole("button", { name: "Rejoin" })).not.toBeInTheDocument();
  });

  it("does not offer a rejoin without a remembered session", () => {
    renderDialog(together());
    expect(screen.queryByTestId("rejoin")).not.toBeInTheDocument();
  });

  it("waits while a rejoin is under way", async () => {
    renderDialog(together({ lastSession: last, starting: true }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rejoin" })).toBeDisabled());
  });

  it("has no accessibility violations", async () => {
    renderDialog(together({ lastSession: last }));
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("TogetherChip", () => {
  it("is not shown without a session", () => {
    const { container } = renderWithProviders(<TogetherChip state={null} onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names the other player and the sync error, and opens the dialog", async () => {
    const onOpen = vi.fn();
    const { user } = renderWithProviders(<TogetherChip state={session()} onOpen={onOpen} />);
    const chip = screen.getByTestId("together-chip");
    expect(chip).toHaveAccessibleName(
      "Practice together: synchronized with Bass laptop, ±3.2 ms, Excellent",
    );
    await user.click(chip);
    expect(onOpen).toHaveBeenCalled();
  });

  it("says when the connection is lost or the session ended", () => {
    const { rerender } = renderWithProviders(
      <TogetherChip state={session({ phase: "reconnecting" })} onOpen={vi.fn()} />,
    );
    expect(screen.getByTestId("together-chip")).toHaveAccessibleName(/reconnecting/);
    rerender(<TogetherChip state={session({ phase: "failed" })} onOpen={vi.fn()} />);
    expect(screen.getByTestId("together-chip")).toHaveAccessibleName(/ended/);
  });

  it("has no accessibility violations", async () => {
    renderWithProviders(<TogetherChip state={session()} onOpen={vi.fn()} />);
    await expectNoA11yViolations();
  });
});

describe("SyncQualityBadge", () => {
  it("shows a dash before the first measurement", () => {
    renderWithProviders(<SyncQualityBadge quality={{ errorMs: Infinity, bucket: "none" }} />);
    expect(screen.getByText("Syncing")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

describe("PracticeTogetherDialog: the tab on its way", () => {
  it("shows the guest the tab being received and the host the tab being sent", () => {
    const { unmount } = renderDialog(
      together({
        state: session({ role: "guest", phase: "syncing" }),
        transfer: { direction: "receive", name: "Riff", done: 3, total: 10 },
      }),
    );
    expect(screen.getByText(/Receiving "Riff" from the host/)).toBeVisible();
    expect(screen.getByRole("progressbar", { name: /Receiving "Riff"/ })).toHaveAttribute(
      "value",
      "3",
    );
    unmount();
    renderDialog(
      together({
        state: session({ role: "host", phase: "synchronized" }),
        transfer: { direction: "send", name: "Riff", done: 10, total: 10 },
      }),
    );
    expect(screen.getByText('Sent "Riff".')).toBeVisible();
  });

  it("shows nothing without a transfer", () => {
    renderDialog(together({ state: session({ phase: "syncing" }) }));
    expect(screen.queryByTestId("tab-transfer")).not.toBeInTheDocument();
  });
});

describe("PracticeTogetherDialog: the audio files of the lanes", () => {
  const sources = (state: Partial<PracticeTogether["sources"]["state"]>) => ({
    ...NO_SOURCE_SHARING,
    state: { ...NO_SOURCE_SHARING.state, ...state },
  });

  it("shows each file on its way with its progress, and says nobody starts yet", () => {
    renderDialog(
      together({
        state: session({ role: "host", phase: "synchronized" }),
        sources: sources({
          complete: false,
          transfers: [
            {
              id: "a".repeat(64),
              name: "Drums · HTDemucs",
              direction: "out",
              peer: "g1",
              done: 45,
              size: 100,
            },
            { id: "b".repeat(64), name: "Bass", direction: "in", peer: "g1", done: 10, size: 100 },
          ],
        }),
      }),
    );
    expect(screen.getByText("Sending Drums · HTDemucs… 45 %")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Getting Bass… 10 %" })).toHaveAttribute(
      "value",
      "10",
    );
    expect(screen.getByText(/Nobody starts until everyone has every file/)).toBeVisible();
  });

  it("says when a file could not be shared", () => {
    renderDialog(
      together({
        state: session({ role: "host", phase: "synchronized" }),
        sources: sources({
          complete: false,
          failed: [{ id: "a".repeat(64), name: "Drums", reason: "quota" }],
        }),
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't share Drums: too much audio has been sent in this session.",
    );
  });

  it("shows nothing when every file is there", () => {
    renderDialog(together({ state: session({ role: "host", phase: "synchronized" }) }));
    expect(screen.queryByTestId("audio-files")).not.toBeInTheDocument();
  });

  it("keeps one live region mounted, and its text changes when a file is waited for", () => {
    const view = renderDialog(
      together({ state: session({ role: "host", phase: "synchronized" }) }),
    );
    const region = screen.getByTestId("audio-files-status");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toBeEmptyDOMElement();
    view.rerender(
      <PracticeTogetherDialog
        open
        onOpenChange={() => {}}
        together={together({
          state: session({ role: "host", phase: "synchronized" }),
          sources: sources({ complete: false }),
        })}
      />,
    );
    // The same element, now with a message: a screen reader announces the change.
    expect(screen.getByTestId("audio-files-status")).toBe(region);
    expect(region).toHaveTextContent("Waiting for the audio files.");
  });

  it("shows the chip how far the files are", () => {
    renderWithProviders(
      <TogetherButton
        state={session({ role: "host", phase: "synchronized" })}
        onOpen={() => {}}
        files={{ percent: 45, failed: false }}
      />,
    );
    expect(screen.getByTestId("together-files")).toHaveTextContent("Files 45 %");
    expect(screen.getByTestId("together-chip")).toHaveAccessibleName(
      /Sharing the audio files: 45 %/,
    );
  });
});

describe("TogetherButton", () => {
  it("is an icon button that opens the dialog while there is no session", async () => {
    const onOpen = vi.fn();
    const { user } = renderWithProviders(<TogetherButton state={null} onOpen={onOpen} />);
    await user.click(screen.getByRole("button", { name: "Practice together" }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("together-chip")).not.toBeInTheDocument();
  });

  it("is the button again after a session closed", () => {
    renderWithProviders(<TogetherButton state={session({ phase: "closed" })} onOpen={vi.fn()} />);
    expect(screen.getByTestId("together-button")).toBeInTheDocument();
  });

  it("becomes the sync chip while a session runs", () => {
    renderWithProviders(<TogetherButton state={session()} onOpen={vi.fn()} />);
    expect(screen.getByTestId("together-chip")).toHaveAttribute("data-phase", "synchronized");
    expect(screen.queryByTestId("together-button")).not.toBeInTheDocument();
  });
});

describe("PracticeTogetherDialog: Edit together (#281)", () => {
  function renderCowrite(t: PracticeTogether, initialMode: "host" | "join" = "host") {
    return renderWithProviders(
      <PracticeTogetherDialog
        open
        onOpenChange={vi.fn()}
        together={t}
        kind="cowrite"
        initialMode={initialMode}
      />,
    );
  }

  it("is titled Edit together, with its own logo, hero and steps", () => {
    renderCowrite(together());
    const dialog = screen.getByRole("dialog", { name: "Edit together" });
    expect(dialog).toHaveAttribute("data-mode", "cowrite");
    expect(within(dialog).getByTestId("together-logo").getAttribute("src")).toMatch(
      /edit-together/,
    );
    expect(dialog.querySelector('[data-hero="edit-together"]')).not.toBeNull();
    expect(within(dialog).getAllByRole("listitem").at(-1)).toHaveTextContent("Edit together");
    expect(screen.getByTestId("mode-hint")).toHaveTextContent("Everyone can edit it");
  });

  it("hosts an Edit together session", async () => {
    const t = together();
    const { user } = renderCowrite(t);
    await user.click(screen.getByRole("button", { name: "Start a session" }));
    expect(t.host).toHaveBeenCalledExactlyOnceWith("lan", "cowrite");
  });

  it("joins expecting Edit together, so the guest is told when the host's session is not", async () => {
    const t = together();
    const { user } = renderCowrite(t, "join");
    await user.type(screen.getByLabelText("Room code"), "abcd-efgh-jkmn-pqrs-tvwx");
    await user.click(screen.getByRole("button", { name: "Join the session" }));
    expect(t.join).toHaveBeenCalledExactlyOnceWith("lan", "ABCD-EFGH-JKMN-PQRS-TVWX", "cowrite");
  });

  it("shows a running session's own kind: a guest let in to Edit together sees it", () => {
    renderDialog(
      together({
        mode: "cowrite",
        state: session({ role: "guest", peers: undefined }),
        edit: { ...NO_SHARED_EDITING, live: true, editable: true },
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Edit together" });
    expect(within(dialog).getByTestId("session-kind")).toHaveTextContent(
      "This is an Edit together session.",
    );
    expect(within(dialog).getByTestId("transport-hint")).toHaveTextContent(
      "Play in the toolbar plays only on your computer",
    );
    expect(within(dialog).getByTestId("guest-edit-status")).toHaveTextContent(
      "You can edit the tab",
    );
  });

  it("tells the host that players join able to edit, and still offers View per player", () => {
    renderDialog(
      together({
        mode: "cowrite",
        state: session(),
        edit: {
          ...NO_SHARED_EDITING,
          live: true,
          guests: [{ id: "ann", name: "Bass laptop", live: true, canEdit: true, granted: true }],
        },
      }),
    );
    expect(screen.getByTestId("allow-everyone")).toHaveTextContent(
      "Players join able to edit: set any of them to View",
    );
    expect(screen.getByRole("radio", { name: "Bass laptop can edit" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Bass laptop can view" })).toBeInTheDocument();
  });

  it("has no accessibility violations, choosing or in the session", async () => {
    const { unmount } = renderCowrite(together());
    await expectNoA11yViolations(screen.getByRole("dialog"));
    unmount();
    renderDialog(together({ mode: "cowrite", state: session() }));
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});

describe("TogetherButton: Edit together (#281)", () => {
  it("is its own toolbar button without a session, and the chip names the session's kind", async () => {
    const onOpen = vi.fn();
    const { user, rerender } = renderWithProviders(
      <TogetherButton state={null} mode="cowrite" onOpen={onOpen} />,
    );
    const button = screen.getByRole("button", { name: "Edit together" });
    expect(button).toHaveAttribute("data-tour", "edit-together");
    await user.click(button);
    expect(onOpen).toHaveBeenCalledOnce();
    rerender(
      <TogetherButton state={session({ mode: "cowrite" })} mode="cowrite" onOpen={onOpen} />,
    );
    expect(screen.getByTestId("together-chip")).toHaveAccessibleName(
      /^Edit together: synchronized with Bass laptop/,
    );
  });
});
