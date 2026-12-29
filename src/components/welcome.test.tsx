import { screen, waitFor, within } from "@testing-library/react";

import { Welcome } from "@/components/welcome";
import { FEATURES } from "@/components/welcome-features";
import { isEnabled } from "@/lib/features";
import { expectNoA11yViolations } from "@/test/axe";
import { backend, mockTauri, OLD_RECENT_MS, STEM_SONG } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";

/** Recent songs as `load_recent_entries` lists them: newest first, one ms apart. */
const files = (...paths: string[]) =>
  paths.map((path, index) => ({ path, openedAt: OLD_RECENT_MS - index }));

function renderWelcome() {
  const onImportAudio = vi.fn();
  const onOpenFile = vi.fn();
  const onNewSong = vi.fn();
  const onShowShortcuts = vi.fn();
  const utils = renderWithProviders(
    <Welcome
      onImportAudio={onImportAudio}
      onOpenFile={onOpenFile}
      onNewSong={onNewSong}
      onShowShortcuts={onShowShortcuts}
    />,
  );
  return { ...utils, onImportAudio, onOpenFile, onNewSong, onShowShortcuts };
}

describe("Welcome", () => {
  it("has one h1 and a logical heading order", () => {
    renderWelcome();

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2, name: "Features" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(FEATURES.length);
  });

  it("starts with the title, without a preview badge", () => {
    renderWelcome();

    expect(screen.queryByText(/early preview/i)).not.toBeInTheDocument();
  });

  it("thanks alphaTab first, after the features, with its logo, and says who made cpal", async () => {
    const onShowLicenses = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onImportAudio={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onShowLicenses={onShowLicenses}
      />,
    );

    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings[headings.length - 3]).toBe("Features");
    expect(headings[headings.length - 2]).toBe("Made possible by open source.");
    // The optional add-ons are a section of their own, after the libraries (#150).
    expect(headings[headings.length - 1]).toBe("Add-ons you download yourself.");
    const section = screen
      .getByRole("heading", { name: "Made possible by open source." })
      .closest("section")!;
    const links = within(section).getAllByRole("link");
    expect(links[0]).toHaveAccessibleName("alphaTab");
    expect(links[0]).toHaveAttribute("href", "https://alphatab.net/");
    expect(within(section).getByRole("link", { name: "star alphaTab on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/CoderLine/alphaTab",
    );
    expect(section).toHaveTextContent("not affiliated with or endorsed by alphaTab");
    // alphaTab, six projects and the star link.
    expect(links).toHaveLength(1 + 6 + 1);
    expect(within(section).getByRole("link", { name: "RustySynth" })).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Basic Pitch" })).toHaveAttribute(
      "href",
      "https://github.com/spotify/basic-pitch",
    );
    expect(within(section).getByRole("link", { name: "Transkun" })).toHaveAttribute(
      "href",
      "https://github.com/Yujia-Yan/Transkun",
    );
    expect(within(section).getByRole("link", { name: "cpal by RustAudio" })).toHaveAttribute(
      "href",
      "https://github.com/RustAudio/cpal",
    );
    expect(within(section).queryByRole("link", { name: "React" })).not.toBeInTheDocument();

    await user.click(within(section).getByRole("button", { name: /View open-source notices/ }));
    expect(onShowLicenses).toHaveBeenCalledOnce();
  });

  it("opens a card with the details and a link when a library is focused", async () => {
    const { user } = renderWelcome();

    await user.tab(); // reaches the first controls; go straight to the library instead
    screen.getByRole("link", { name: "RustySynth" }).focus();

    expect(await screen.findByText(/Turns notes and SoundFonts into sound/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Explore project/ })).toHaveAttribute(
      "href",
      "https://github.com/sinshu/rustysynth",
    );
  });

  it("orders the features: what works first, the AI ideas last, Hum to accompaniment at the end", () => {
    expect(FEATURES.map((f) => `${f.title} (${f.badge})`)).toEqual([
      "Open, play and practice (Available)",
      "Write tabs and scores (Available)",
      "Learning mode (Available)",
      "Audio to tab (AI · Beta)",
      "Record to tab (Beta)",
      "Cloud sync (Available)",
      "Stem separation (Beta)",
      "Practice together (Available)",
      "Audio tracks & editing (Available)",
      "Speech to tab (AI · Coming soon)",
      "Hum to accompaniment (AI · Coming soon)",
    ]);
  });

  it("gives every feature the badge of its status, and 'coming soon' only to what is not built", () => {
    const badges = {
      available: ["Available"],
      beta: ["Beta", "AI · Beta"],
      soon: ["Coming soon", "AI · Coming soon"],
    };
    for (const feature of FEATURES) {
      expect(badges[feature.status]).toContain(feature.badge);
    }
    // The AI ideas that are still switched off in src/lib/features.json, and nothing else.
    expect(FEATURES.filter((f) => f.status === "soon").map((f) => f.title)).toEqual([
      "Speech to tab",
      "Hum to accompaniment",
    ]);
    expect(isEnabled("speech-2-tab")).toBe(false);
    expect(isEnabled("hum-2-accompaniment")).toBe(false);
    // What 1.3 ships: audio lanes are out of "coming soon".
    expect(FEATURES.find((f) => f.title === "Audio tracks & editing")?.status).toBe("available");
  });

  it("shows a card with the artwork, the status and the text for every feature", () => {
    renderWelcome();

    const list = within(screen.getByRole("region", { name: "Features" })).getAllByRole("list")[0]!;
    const cards = list.querySelectorAll(":scope > li");
    expect(cards).toHaveLength(FEATURES.length);
    for (const [index, feature] of FEATURES.entries()) {
      const card = within(cards[index] as HTMLElement);
      // The artwork carries the title, so the title is its text alternative (and a heading for screen readers).
      expect(card.getByRole("img", { name: feature.title })).toHaveAttribute("src");
      expect(card.getByRole("heading", { level: 3, name: feature.title })).toBeInTheDocument();
      expect(card.getByText(feature.badge)).toBeInTheDocument();
      expect(card.getByText(feature.description)).toBeInTheDocument();
    }
  });

  describe("Record to tab", () => {
    const findPopup = () =>
      waitFor(() => {
        const found = document.querySelector("[data-slot=hover-card-content]");
        expect(found).not.toBeNull();
        return found!;
      });
    const card = () => screen.getByRole("heading", { name: "Record to tab" }).closest("article")!;

    it("is a beta whose Limits button describes what it can't do yet", () => {
      renderWelcome();
      expect(within(card()).getByText("Beta")).toBeInTheDocument();
      const limits = within(card()).getByRole("button", { name: "Limits" });
      expect(limits).toHaveAccessibleDescription(/Guitar, bass, piano and drums\./);
      expect(limits).toHaveAccessibleDescription(/Guitar: roughly 7 of 10 notes are found/);
      expect(limits).toHaveAccessibleDescription(/Piano, built-in model: .* about 86%/);
      expect(limits).toHaveAccessibleDescription(/High accuracy model .* about 99%/);
      expect(limits).toHaveAccessibleDescription(/a real recording will score lower/);
      expect(limits).toHaveAccessibleDescription(/Drums: kick, snare and hi-hat/);
      expect(limits).toHaveAccessibleDescription(/correct it by hand/);
    });

    it("shows the limits in a popup when its button has focus", async () => {
      const { user } = renderWelcome();
      await user.tab();
      while (document.activeElement !== within(card()).getByRole("button", { name: "Limits" })) {
        await user.tab();
      }
      const popup = await findPopup();
      expect(popup).toHaveTextContent("No cloud AI");
      expect(popup).toHaveTextContent("use an existing recording");
    });

    it("shows the limits in a popup when hovering the Limits button itself", async () => {
      const { user } = renderWelcome();
      await user.hover(within(card()).getByRole("button", { name: "Limits" }));
      expect(await findPopup()).toHaveTextContent("Guitar, bass, piano and drums.");
    });

    it("shows the limits in a popup on hover", async () => {
      const { user } = renderWelcome();
      await user.hover(card());
      expect(await findPopup()).toHaveTextContent("Guitar, bass, piano and drums.");
    });
  });

  it("lists the tools of Learning mode", () => {
    renderWelcome();

    const card = screen.getByRole("heading", { name: "Learning mode" }).closest("article")!;
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Speed Trainer", "Loops", "Metronome", "Fretboard view", "Follow mode"]);
  });

  it("has the artwork of every feature, named after it", () => {
    // src/assets/features/<feature title as a file name>.png
    const names = FEATURES.map((f) =>
      f.title
        .toLowerCase()
        .replace(/[^a-z]+/g, "-")
        .replace(/^-|-$/g, ""),
    );
    expect(names).toEqual([
      "open-play-and-practice",
      "write-tabs-and-scores",
      "learning-mode",
      "audio-to-tab",
      "record-to-tab",
      "cloud-sync",
      "stem-separation",
      "practice-together",
      "audio-tracks-editing",
      "speech-to-tab",
      "hum-to-accompaniment",
    ]);
    for (const [index, feature] of FEATURES.entries()) {
      expect(feature.image).toContain(names[index]!);
    }
  });

  it("wires up the primary actions", async () => {
    const { user, onImportAudio, onOpenFile, onNewSong, onShowShortcuts } = renderWelcome();

    await user.click(screen.getByRole("button", { name: "Open a tab" }));
    await user.click(screen.getByRole("button", { name: "New tab" }));
    await user.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));

    await user.click(screen.getByRole("button", { name: "Import from Audio" }));
    expect(onImportAudio).toHaveBeenCalledOnce();
    expect(onOpenFile).toHaveBeenCalledOnce();
    expect(onNewSong).toHaveBeenCalledOnce();
    expect(onShowShortcuts).toHaveBeenCalledOnce();
  });

  it("has no accessibility violations", async () => {
    renderWelcome();
    await expectNoA11yViolations();
  });
});

describe("Welcome: the tour", () => {
  const base = {
    onImportAudio: vi.fn(),
    onOpenFile: vi.fn(),
    onNewSong: vi.fn(),
    onShowShortcuts: vi.fn(),
  };

  it("offers the tour and wires Start and Skip", async () => {
    const onStart = vi.fn();
    const onSkip = vi.fn();
    const { user } = renderWithProviders(<Welcome {...base} tour={{ onStart, onSkip }} />);

    expect(
      screen.getByRole("heading", { name: "New here? Take a quick tour" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Take a quick tour" }));
    expect(onStart).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(onSkip).toHaveBeenCalledOnce();
    await expectNoA11yViolations();
  });

  it("has no tour offer without the tour prop", () => {
    renderWithProviders(<Welcome {...base} />);
    expect(screen.queryByText("New here? Take a quick tour")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skip for now" })).not.toBeInTheDocument();
  });

  it("has a Take a tour button, last, only when the tour can start", async () => {
    const onTakeTour = vi.fn();
    const { user, unmount } = renderWithProviders(<Welcome {...base} onTakeTour={onTakeTour} />);
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons.indexOf("Take a tour")).toBe(buttons.indexOf("Keyboard shortcuts") + 1);
    await user.click(screen.getByRole("button", { name: "Take a tour" }));
    expect(onTakeTour).toHaveBeenCalledOnce();
    unmount();

    renderWithProviders(<Welcome {...base} />);
    expect(screen.queryByRole("button", { name: "Take a tour" })).not.toBeInTheDocument();
  });
});

describe("Welcome: recent songs", () => {
  const recent = files(
    "/Users/me/Songs/riff.gp5",
    "/Users/me/Songs/solo.gp",
    "C:\\Music\\tabs\\intro.gp4",
  );

  it("shows nothing without recent songs", () => {
    renderWelcome();
    expect(screen.queryByRole("heading", { name: "Recent songs" })).not.toBeInTheDocument();
  });

  it("lists the recent songs with their folders and opens one", async () => {
    const onOpenRecent = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onImportAudio={vi.fn()}
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        recent={recent}
        onOpenRecent={onOpenRecent}
      />,
    );

    expect(screen.getByRole("heading", { level: 2, name: "Recent songs" })).toBeInTheDocument();
    const riff = screen.getByRole("button", { name: /^riff\.gp5/ });
    expect(riff).toHaveTextContent("Songs");
    expect(screen.getByRole("button", { name: /^intro\.gp4/ })).toHaveTextContent("tabs");
    await user.click(riff);
    expect(onOpenRecent).toHaveBeenCalledWith("/Users/me/Songs/riff.gp5");
  });

  it("has no accessibility violations", async () => {
    renderWithProviders(
      <Welcome
        onImportAudio={vi.fn()}
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        recent={recent}
        onOpenRecent={vi.fn()}
      />,
    );
    await expectNoA11yViolations();
  });
});

describe("Welcome: optional add-ons (#150)", () => {
  it("credits MuScriptor in a section of its own, as an add-on the user downloads", async () => {
    const { user } = renderWelcome();
    const section = screen
      .getByRole("heading", { name: "Add-ons you download yourself." })
      .closest("section")!;
    expect(within(section).getByRole("link", { name: "MuScriptor" })).toHaveAttribute(
      "href",
      "https://huggingface.co/MuScriptor",
    );
    expect(section).toHaveTextContent("Kyutai and Mirelo");
    // Both organisations are credited by name with a link of their own, as text.
    expect(within(section).getByRole("link", { name: "Kyutai" })).toHaveAttribute(
      "href",
      "https://kyutai.org/",
    );
    expect(within(section).getByRole("link", { name: "Mirelo" })).toHaveAttribute(
      "href",
      "https://mirelo.ai/",
    );
    expect(section).toHaveTextContent("CC BY-NC 4.0");
    expect(section).toHaveTextContent("Non-commercial use only");
    // Text only: no logos of the model's authors.
    expect(section.querySelector("img")).toBeNull();
    // The facts sit in a collapsed accordion.
    const trigger = within(section).getByRole("button", { name: "Powered by MuScriptor" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(within(section).getByRole("link", { name: "Online demo" })).toHaveAttribute(
      "href",
      "https://muscriptor.kyutai.org/",
    );
    expect(section).toHaveTextContent("not affiliated with or endorsed by Kyutai or Mirelo");
  });
});

describe("Welcome: recent cloud songs (#187)", () => {
  it("shows the remembered file name with the provider label", async () => {
    localStorage.setItem("smart-beat:cloud-names", JSON.stringify({ "drive:abc": "riff.gp" }));
    const onOpenRecent = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        recent={files("drive:abc")}
        onOpenRecent={onOpenRecent}
      />,
    );

    const card = screen.getByRole("button", { name: /^riff\.gp/ });
    expect(card).toHaveTextContent("Google Drive");
    const logo = card.querySelector("img");
    expect(logo).toHaveAttribute("aria-hidden", "true");
    expect(logo).toHaveAttribute("alt", "");
    await user.click(card);
    expect(onOpenRecent).toHaveBeenCalledWith("drive:abc");
  });
});

describe("Welcome: stem separation (#186)", () => {
  it("has a Stem separation button after Open a tab that opens the dialog", async () => {
    const onSeparateStems = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onImportAudio={vi.fn()}
        onSeparateStems={onSeparateStems}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
      />,
    );

    const buttons = screen.getAllByRole("button").map((button) => button.textContent);
    // New tab and Open a tab come first, then the stem buttons, then Import from Audio.
    expect(buttons.indexOf("Open a tab")).toBe(buttons.indexOf("New tab") + 1);
    expect(buttons.indexOf("Stem separation")).toBe(buttons.indexOf("Open a tab") + 1);
    expect(buttons.indexOf("Import from Audio")).toBe(buttons.indexOf("Stem separation") + 1);
    await user.click(screen.getByRole("button", { name: "Stem separation" }));
    expect(onSeparateStems).toHaveBeenCalledOnce();
  });

  it("makes New tab and Stem separation the primary buttons and the others outlined", () => {
    renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onImportAudio={vi.fn()}
        onSeparateStems={vi.fn()}
        onOpenStemBundle={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
      />,
    );
    const primary = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("data-variant") === "default";
    expect(primary("New tab")).toBe(true);
    expect(primary("Stem separation")).toBe(true);
    for (const name of [
      "Open a tab",
      "Open saved stems",
      "Import from Audio",
      "Keyboard shortcuts",
    ]) {
      expect(primary(name)).toBe(false);
    }
  });

  it("has an Open saved stems button right after Stem separation that asks to open a file", async () => {
    const onOpenStemBundle = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onSeparateStems={vi.fn()}
        onOpenStemBundle={onOpenStemBundle}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
      />,
    );
    const buttons = screen.getAllByRole("button").map((button) => button.textContent);
    expect(buttons.indexOf("Open saved stems")).toBe(buttons.indexOf("Stem separation") + 1);
    await user.click(screen.getByRole("button", { name: "Open saved stems" }));
    expect(onOpenStemBundle).toHaveBeenCalledOnce();
  });

  it("has a Practice together button right after Open saved stems", async () => {
    const onPracticeTogether = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onSeparateStems={vi.fn()}
        onOpenStemBundle={vi.fn()}
        onPracticeTogether={onPracticeTogether}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
      />,
    );
    const buttons = screen.getAllByRole("button").map((button) => button.textContent);
    expect(buttons.indexOf("Practice together")).toBe(buttons.indexOf("Open saved stems") + 1);
    await user.click(screen.getByRole("button", { name: "Practice together" }));
    expect(onPracticeTogether).toHaveBeenCalledOnce();
  });

  it("has an Edit together button right after Practice together (#281)", async () => {
    const onEditTogether = vi.fn();
    const onPracticeTogether = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onPracticeTogether={onPracticeTogether}
        onEditTogether={onEditTogether}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
      />,
    );
    const buttons = screen.getAllByRole("button").map((button) => button.textContent);
    expect(buttons.indexOf("Edit together")).toBe(buttons.indexOf("Practice together") + 1);
    await user.click(screen.getByRole("button", { name: "Edit together" }));
    expect(onEditTogether).toHaveBeenCalledOnce();
    expect(onPracticeTogether).not.toHaveBeenCalled();
    // A button, not a feature card of its own.
    expect(
      within(screen.getByRole("region", { name: "Features" })).queryByRole("heading", {
        name: "Edit together",
      }),
    ).not.toBeInTheDocument();
  });

  it("leaves the Edit together button out without a handler", () => {
    renderWithProviders(
      <Welcome onOpenFile={vi.fn()} onNewSong={vi.fn()} onShowShortcuts={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "Edit together" })).not.toBeInTheDocument();
  });

  it("leaves the Practice together button out without a handler", () => {
    renderWithProviders(
      <Welcome onOpenFile={vi.fn()} onNewSong={vi.fn()} onShowShortcuts={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "Practice together" })).not.toBeInTheDocument();
  });

  it("leaves the buttons and the separated songs out while the feature is off", () => {
    renderWithProviders(
      <Welcome onOpenFile={vi.fn()} onNewSong={vi.fn()} onShowShortcuts={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "Stem separation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open saved stems" })).not.toBeInTheDocument();
    expect(screen.queryByText("Your separated songs")).not.toBeInTheDocument();
  });

  const BLUE_HOUR = { ...STEM_SONG, id: "fedcba9876543210", name: "Blue Hour" };

  it("lists the separated songs in Recent, opens one and deletes one", async () => {
    mockTauri();
    backend.stemSongs = [STEM_SONG, BLUE_HOUR];
    const onOpenStemSong = vi.fn();
    const { user } = renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onOpenStemSong={onOpenStemSong}
      />,
    );

    const heading = await screen.findByRole("heading", { level: 2, name: "Recent songs" });
    expect(screen.queryByRole("heading", { name: "Your separated songs" })).not.toBeInTheDocument();
    const section = heading.closest("section")!;
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(within(section).getAllByText(/3:35 · 5 parts · Fast/)).toHaveLength(2);
    expect(within(section).getAllByText("Stems")).toHaveLength(2);

    await user.click(within(section).getByRole("button", { name: /^Blue Hour/ }));
    expect(onOpenStemSong).toHaveBeenCalledWith(expect.objectContaining({ name: "Blue Hour" }));

    // Deleting asks first, and Keep changes nothing.
    await user.click(within(section).getByRole("button", { name: "Delete Neon Nights" }));
    await user.click(within(section).getByRole("button", { name: "Keep" }));
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    await user.click(within(section).getByRole("button", { name: "Delete Neon Nights" }));
    await user.click(
      within(section).getByRole("button", { name: "Delete the stems of Neon Nights" }),
    );
    await waitFor(() => expect(within(section).getAllByRole("listitem")).toHaveLength(1));
    expect(backend.stemSongs.map((song) => song.name)).toEqual(["Blue Hour"]);
  });

  it("mixes separated songs and tabs in one list, the one used last first (#275)", async () => {
    mockTauri();
    backend.stemSongs = [
      { ...STEM_SONG, name: "Old", id: "a1", createdAtMs: 1_000, lastOpened: null },
      { ...STEM_SONG, name: "Reopened", id: "a2", createdAtMs: 500, lastOpened: 9_000 },
      { ...STEM_SONG, name: "Newer", id: "a3", createdAtMs: 2_000, lastOpened: null },
    ];
    renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onOpenStemSong={vi.fn()}
        recent={[
          { path: "/Songs/riff.gp5", openedAt: 10_000 },
          { path: "/Songs/solo.gp5", openedAt: 1_500 },
        ]}
        onOpenRecent={vi.fn()}
      />,
    );
    await screen.findByText("Reopened");
    const section = screen.getByRole("heading", { name: "Recent songs" }).closest("section")!;
    const names = within(section)
      .getAllByRole("listitem")
      .map((item) => item.querySelector("span.truncate")?.textContent);
    expect(names).toEqual(["riff.gp5", "Reopened", "Newer", "solo.gp5", "Old"]);
  });

  it("marks a saved song with Saved", async () => {
    mockTauri();
    backend.stemSongs = [{ ...STEM_SONG, savedPath: "/Music/Neon Nights.sbstems" }, BLUE_HOUR];
    renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onOpenStemSong={vi.fn()}
      />,
    );
    const saved = await screen.findAllByText("Saved");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.closest("li")).toHaveTextContent("Neon Nights");
  });

  it("marks a song saved in the linked cloud folder with a cloud icon, and no other", async () => {
    mockTauri();
    backend.cloudFolder = "/Users/me/Dropbox";
    backend.stemSongs = [
      { ...STEM_SONG, savedPath: "/Users/me/Dropbox/Neon Nights.sbstems" },
      { ...BLUE_HOUR, savedPath: "/Users/me/Dropbox-old/Blue Hour.sbstems" },
    ];
    renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onOpenStemSong={vi.fn()}
      />,
    );
    const marks = await screen.findAllByRole("img", { name: "Saved in your cloud folder" });
    expect(marks).toHaveLength(1);
    expect(marks[0]!.closest("li")).toHaveTextContent("Neon Nights");
    expect(await screen.findAllByText("Saved")).toHaveLength(2);
  });

  it("shows no cloud icon when no folder is linked", async () => {
    mockTauri();
    backend.stemSongs = [{ ...STEM_SONG, savedPath: "/Users/me/Dropbox/Neon Nights.sbstems" }];
    renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onOpenStemSong={vi.fn()}
      />,
    );
    await screen.findByText("Saved");
    expect(screen.queryByRole("img", { name: "Saved in your cloud folder" })).toBeNull();
  });

  it("shows no Recent section when nothing was opened or separated", async () => {
    mockTauri();
    renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onOpenStemSong={vi.fn()}
        onOpenRecent={vi.fn()}
      />,
    );
    await waitFor(() => expect(backend.stemSongs).toEqual([]));
    expect(screen.queryByRole("heading", { name: "Recent songs" })).not.toBeInTheDocument();
  });

  it("describes the feature as a beta with its limits", () => {
    const feature = FEATURES.find((f) => f.title === "Stem separation")!;
    expect(feature.status).toBe("beta");
    expect(feature.limits?.length).toBeGreaterThan(2);
  });
});

describe("Welcome: Favourites (#279)", () => {
  const RIFF = "/Users/me/Songs/riff.gp5";

  function renderStarred(extra: Partial<React.ComponentProps<typeof Welcome>> = {}) {
    return renderWithProviders(
      <Welcome
        onOpenFile={vi.fn()}
        onNewSong={vi.fn()}
        onShowShortcuts={vi.fn()}
        onOpenStemSong={vi.fn()}
        recent={files(RIFF, "/Users/me/Songs/solo.gp")}
        onOpenRecent={vi.fn()}
        {...extra}
      />,
    );
  }

  it("has no Favourites section while nothing is starred", async () => {
    mockTauri();
    renderStarred();
    await screen.findByRole("heading", { name: "Recent songs" });
    expect(screen.queryByRole("heading", { name: "Favourites" })).not.toBeInTheDocument();
  });

  it("stars a recent song: it shows in Favourites, above Recent songs, and every star follows", async () => {
    mockTauri();
    backend.files.set(RIFF, new Uint8Array([1]));
    const onOpenRecent = vi.fn();
    const { user } = renderStarred({ onOpenRecent });
    const star = await screen.findByRole("button", { name: "Add riff.gp5 to Favourites" });
    expect(star).toHaveAttribute("aria-pressed", "false");
    await user.click(star);

    const favourites = (await screen.findByRole("heading", { name: "Favourites" })).closest(
      "section",
    )!;
    const recent = screen.getByRole("heading", { name: "Recent songs" }).closest("section")!;
    // Favourites come first.
    expect(
      favourites.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(favourites).getAllByRole("listitem")).toHaveLength(1);
    // Both stars of the song are on.
    const stars = screen.getAllByRole("button", { name: "Remove riff.gp5 from Favourites" });
    expect(stars).toHaveLength(2);
    stars.forEach((s) => expect(s).toHaveAttribute("aria-pressed", "true"));
    await user.click(within(favourites).getByRole("button", { name: /^riff\.gp5/ }));
    expect(onOpenRecent).toHaveBeenCalledWith(RIFF);

    // Unstarring (with the keyboard) empties the section, which goes away.
    within(favourites).getByRole("button", { name: "Remove riff.gp5 from Favourites" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Favourites" })).not.toBeInTheDocument(),
    );
    expect(backend.favourites).toEqual([]);
  });

  it("keeps a favourite that left Recent, and stars separated songs too", async () => {
    mockTauri();
    backend.files.set("/Old/gone-from-recent.gp5", new Uint8Array([1]));
    backend.stemSongs = [STEM_SONG];
    backend.favourites = [
      { kind: "tab", path: "/Old/gone-from-recent.gp5" },
      { kind: "stem", id: STEM_SONG.id },
    ];
    renderStarred();
    const section = (await screen.findByRole("heading", { name: "Favourites" })).closest(
      "section",
    )!;
    await within(section).findByText(STEM_SONG.name);
    expect(within(section).getByRole("button", { name: /^gone-from-recent\.gp5/ })).toBeVisible();
    expect(
      within(section).getByRole("button", { name: `Remove ${STEM_SONG.name} from Favourites` }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("offers to remove a favourite whose file or separated song is gone", async () => {
    mockTauri();
    backend.favourites = [
      { kind: "tab", path: "/Users/me/Songs/deleted.gp5" },
      { kind: "stem", id: "cccccccccccccccc" },
    ];
    const { user } = renderStarred();
    const section = (await screen.findByRole("heading", { name: "Favourites" })).closest(
      "section",
    )!;
    await within(section).findByText("The file is missing");
    expect(within(section).getByText("No longer in the stem library")).toBeInTheDocument();
    await user.click(
      within(section).getByRole("button", { name: "Remove deleted.gp5 from Favourites" }),
    );
    expect(backend.favourites).toEqual([{ kind: "stem", id: "cccccccccccccccc" }]);
    await user.click(
      within(section).getByRole("button", { name: "Remove Separated song from Favourites" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Favourites" })).not.toBeInTheDocument(),
    );
  });

  it("does not call a starred separated song gone before the library is read", async () => {
    // The library list never arrives (it failed): the song may well still be there.
    mockTauri({ stems_list: () => Promise.reject(new Error("offline")) });
    backend.files.set(RIFF, new Uint8Array([1]));
    backend.favourites = [
      { kind: "tab", path: RIFF },
      { kind: "stem", id: STEM_SONG.id },
    ];
    renderStarred();
    const section = (await screen.findByRole("heading", { name: "Favourites" })).closest(
      "section",
    )!;
    await within(section).findByRole("button", { name: /^riff\.gp5/ });
    expect(within(section).queryByText("No longer in the stem library")).not.toBeInTheDocument();
    expect(within(section).queryAllByTestId("missing-favourite")).toHaveLength(0);
  });

  it("has no accessibility violations with a Favourites section", async () => {
    mockTauri();
    backend.files.set(RIFF, new Uint8Array([1]));
    backend.favourites = [{ kind: "tab", path: RIFF }];
    renderStarred();
    await screen.findByRole("heading", { name: "Favourites" });
    await expectNoA11yViolations();
  });
});
