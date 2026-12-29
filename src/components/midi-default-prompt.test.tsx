import { act, screen, waitFor } from "@testing-library/react";

import { MidiDefaultPrompt } from "@/components/midi-default-prompt";
import { MIDI_DEFAULT_PROMPT_KEY, startupIsQuiet } from "@/lib/midi-default-prompt";
import { expectNoA11yViolations } from "@/test/axe";
import { renderWithProviders } from "@/test/render";
import { backend, mockTauri } from "@/test/tauri";

const NOT_DEFAULT = { supported: true, isDefault: false, opensSettings: false };

function renderPrompt({ blocked = false }: { blocked?: boolean } = {}) {
  const view = renderWithProviders(<MidiDefaultPrompt blocked={blocked} settleMs={0} />);
  return {
    ...view,
    rerenderBlocked: (next: boolean) =>
      view.rerender(<MidiDefaultPrompt blocked={next} settleMs={0} />),
  };
}

const findPrompt = () => screen.findByRole("dialog", { name: "Open MIDI files with Smart Beat?" });
const makes = (calls: { cmd: string }[]) =>
  calls.filter((c) => c.cmd === "make_midi_default_app").length;

/** Lets the state read and a few looks at the start screen go by. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

describe("MidiDefaultPrompt", () => {
  it("asks once when Smart Beat is not the default app for MIDI files", async () => {
    const calls = mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    renderPrompt();

    const dialog = await findPrompt();
    expect(dialog).toHaveAccessibleDescription(/\.mid or \.midi file/);
    expect(screen.getByRole("button", { name: "Make default" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Not now" })).toBeEnabled();
    expect(screen.getByTestId("midi-default-logo")).toHaveAttribute("alt", "");
    // Nothing changes until the user says so.
    expect(makes(calls)).toBe(0);
    expect(localStorage.getItem(MIDI_DEFAULT_PROMPT_KEY)).toBeNull();
    await expectNoA11yViolations();
  });

  it("makes Smart Beat the default on Make default, then closes", async () => {
    const calls = mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const { user } = renderPrompt();

    await findPrompt();
    await user.click(screen.getByRole("button", { name: "Make default" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(makes(calls)).toBe(1);
    expect(backend.midiDefault.isDefault).toBe(true);
    expect(localStorage.getItem(MIDI_DEFAULT_PROMPT_KEY)).toBe("make-default");
  });

  it("remembers Not now and does not ask again", async () => {
    const calls = mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const { user, unmount } = renderPrompt();

    await findPrompt();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(localStorage.getItem(MIDI_DEFAULT_PROMPT_KEY)).toBe("not-now");
    expect(makes(calls)).toBe(0);

    // The next start.
    unmount();
    renderPrompt();
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // The first start read the state, and read it again just before asking; the next one none.
    expect(calls.filter((c) => c.cmd === "midi_default_app")).toHaveLength(2);
  });

  it("counts Escape as Not now", async () => {
    const calls = mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const { user } = renderPrompt();

    await findPrompt();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(localStorage.getItem(MIDI_DEFAULT_PROMPT_KEY)).toBe("not-now");
    expect(makes(calls)).toBe(0);
  });

  it("counts the close button as Not now", async () => {
    mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const { user } = renderPrompt();

    await findPrompt();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(localStorage.getItem(MIDI_DEFAULT_PROMPT_KEY)).toBe("not-now");
  });

  it("starts on Not now, and the buttons read in order", async () => {
    mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const { user } = renderPrompt();

    await findPrompt();
    await waitFor(() => expect(screen.getByRole("button", { name: "Not now" })).toHaveFocus());
    await user.tab();
    expect(screen.getByRole("button", { name: "Make default" })).toHaveFocus();
  });

  it("does not ask when it was answered before", async () => {
    const calls = mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    localStorage.setItem(MIDI_DEFAULT_PROMPT_KEY, "not-now");
    renderPrompt();
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.some((c) => c.cmd === "midi_default_app")).toBe(false);
  });

  it("does not ask when Smart Beat already is the default", async () => {
    mockTauri();
    renderPrompt();
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not ask when the system does not say which app it is", async () => {
    mockTauri();
    backend.midiDefault = { supported: true, isDefault: null, opensSettings: true };
    renderPrompt();
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not ask when this version cannot set it", async () => {
    mockTauri();
    backend.midiDefault = { supported: false, isDefault: false, opensSettings: false };
    renderPrompt();
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not ask outside the desktop app", async () => {
    renderPrompt();
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("waits while another start-up window may still open", async () => {
    mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const { rerenderBlocked } = renderPrompt({ blocked: true });
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerenderBlocked(false);
    expect(await findPrompt()).toBeInTheDocument();
  });

  it("does not ask when Smart Beat became the default while it waited (Settings)", async () => {
    const calls = mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const { rerenderBlocked } = renderPrompt({ blocked: true });
    await settle();

    // Help › Settings › Open MIDI files with Smart Beat, while the question was waiting.
    backend.midiDefault = { ...NOT_DEFAULT, isDefault: true };
    rerenderBlocked(false);
    await settle();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(makes(calls)).toBe(0);
    // Not an answer of the user's: nothing is remembered.
    expect(localStorage.getItem(MIDI_DEFAULT_PROMPT_KEY)).toBeNull();
  });

  it("waits for the splash and for other dialogs to go", async () => {
    mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    const splash = document.createElement("div");
    splash.id = "splash";
    document.body.append(splash);
    const other = document.createElement("div");
    other.setAttribute("role", "dialog");
    document.body.append(other);
    renderPrompt();

    await settle();
    expect(startupIsQuiet()).toBe(false);
    expect(screen.queryByRole("dialog", { name: /Open MIDI files/ })).not.toBeInTheDocument();

    splash.remove();
    await settle();
    expect(screen.queryByRole("dialog", { name: /Open MIDI files/ })).not.toBeInTheDocument();

    other.remove();
    expect(await findPrompt()).toBeInTheDocument();
  });

  it("shows why Make default failed instead of closing, and can try again", async () => {
    mockTauri();
    backend.midiDefault = { ...NOT_DEFAULT };
    backend.midiDefaultError = "Launch Services said no";
    const { user } = renderPrompt();

    const dialog = await findPrompt();
    await user.click(screen.getByRole("button", { name: "Make default" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Smart Beat could not be made the default app for MIDI files. Launch Services said no",
    );
    expect(dialog).toBeInTheDocument();
    await expectNoA11yViolations();

    backend.midiDefaultError = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(backend.midiDefault.isDefault).toBe(true);
  });

  it("on Windows, says that Make default opens Default apps, then closes", async () => {
    const calls = mockTauri();
    backend.midiDefault = { supported: true, isDefault: false, opensSettings: true };
    const { user } = renderPrompt();

    await findPrompt();
    expect(screen.getByText(/Windows asks you to choose Smart Beat yourself/)).toHaveTextContent(
      /Make default opens Settings › Default apps/,
    );
    await user.click(screen.getByRole("button", { name: "Make default" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(makes(calls)).toBe(1);
  });
});
