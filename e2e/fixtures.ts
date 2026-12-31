import { readFile } from "node:fs/promises";
import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";

type MenuAction =
  | "new-song"
  | "open"
  | "cloud-library"
  | "record-models"
  | "stem-models"
  | "import-audio"
  | "record-to-tab"
  | "toggle-favourite"
  | "save"
  | "save-as"
  | "export-all"
  | "export-gp"
  | "export-gp5"
  | "export-gp4"
  | "export-gp3"
  | "export-musicxml"
  | "export-midi"
  | "export-alphatex"
  | "export-ascii-tab"
  | "export-audio"
  | "export-audio-m4a"
  | "export-pdf"
  | "print"
  | "transpose"
  | "fix-bar-durations"
  | "undo"
  | "redo"
  | "toggle-edit-mode"
  | "toggle-theme"
  | "toggle-fretboard"
  | "toggle-mixer"
  | "toggle-inspector"
  | "toggle-practice-view"
  | "add-track"
  | "add-audio-lane"
  | "import-audio-file"
  | "duplicate-track"
  | "remove-track"
  | "track-settings"
  | "lyrics"
  | "bar-settings"
  | "toggle-repeat-start"
  | "toggle-repeat-end"
  | "bend"
  | "toggle-hammer-pull"
  | "toggle-slide"
  | "toggle-vibrato"
  | "toggle-palm-mute"
  | "toggle-let-ring"
  | "toggle-dead-note"
  | "toggle-ghost-note"
  | "toggle-harmonic"
  | "toggle-accent"
  | "toggle-staccato"
  | "text"
  | "chord"
  | "scale-tool"
  | "toggle-loop"
  | "speed-trainer"
  | "practice-together"
  | "edit-together"
  | "toggle-metronome"
  | "toggle-count-in"
  | "shortcuts"
  | "licenses"
  | "check-for-updates"
  | "tour"
  | "tour-editing"
  | "tour-speed-trainer"
  | "tour-effects"
  | "tour-record-to-tab"
  | "demo-song"
  | "whats-new"
  | "reset-tips"
  | "report-bug"
  | "about";

interface MenuState {
  songOpen: boolean;
  undo: string | null;
  redo: string | null;
  canRemoveTrack: boolean;
  editMode: boolean;
  fretboard: boolean;
  mixer: boolean;
  inspector: boolean;
  practiceView: boolean;
  loop: boolean;
  metronome: boolean;
  countIn: boolean;
  repeatStart: boolean;
  repeatEnd: boolean;
  hasNote: boolean;
  noteEffects: Record<string, boolean>;
  /** File › Add to Favourites (#279): null or left out while it is off. */
  favourite?: boolean | null;
}

interface MixerSettings {
  version: number;
  master: number;
  tracks: { volume: number; pan: number; mute: boolean; solo: boolean }[];
  focus?: number;
  focusMode?: string;
  trackColors?: (string | null)[];
  /** The audio lanes (only Save stores them; #280). */
  audio?: unknown;
}

declare global {
  interface Window {
    __muscriptor: {
      terms: Record<"small" | "medium" | "large", boolean>;
      rightsConfirmed: boolean[];
      installed: Record<"small" | "medium" | "large", boolean>;
      downloads: string[];
      cancelled: number;
      deleted: string[];
      hold: boolean;
      fail: string | null;
      release: (() => void) | null;
      abort: (() => void) | null;
    };
    /** Practice together (#158): the simulated other player (see e2e/tauri-mock.js). */
    __practiceTogether: {
      sent: { type: string; [key: string]: unknown }[];
      /** The connection each sent frame went to. */
      sentTo: number[];
      /** The guests the host kicked (`ban`: also turned their address away). */
      kicked: { conn: number; ban: boolean }[];
      auto: boolean;
      /** What the app's `practice_send` calls: records the frame and answers it. */
      receive: (text: string, conn?: number) => void;
      frame: (msg: Record<string, unknown>, conn?: number) => number;
      state: (
        state: "connecting" | "open" | "reconnecting" | "closed",
        detail?: string,
        conn?: number,
      ) => number;
      sentOf: (type: string, conn?: number) => { type: string; [key: string]: unknown }[];
    };
    __emitMenuAction: (action: MenuAction) => number;
    /** Asks before quitting like the core does (#280); returns how many listeners got it. */
    __emitQuitRequested: () => number;
    /** What the UI did about quitting (#280): armed the guard, allowed or confirmed a quit. */
    __quit: { armed: boolean; allowed: boolean; confirmed: number };
    __emitTauriEvent: (event: string, payload: unknown) => number;
    __dialogResult: string | null;
    __pdfExports?: { path: string; page: Record<string, unknown>; parts: number }[];
    __pdfFail?: string;
    /** Report a bug (#267): what was sent, what was opened in the browser, and the answer. */
    __bugReports?: { title: string; diagnostics: Record<string, unknown> }[];
    __bugReportPages?: { kind: string; title: string; body: string }[];
    __bugReportAnswer?: { status: "rate-limited" | "unavailable" };
    __engineChains?: Record<string, { type: string }[]>;
    __pluginsEnabled?: boolean;
    __pluginLoading?: boolean;
    __engineConfig: {
      sounds: Record<string, { sounds: unknown[][]; switches: [number, number][] }>;
      automation: Record<string, { enabled: boolean; volume: [number, number][] }>;
      eq: Record<string, { lowDb: number; graphic?: number[] }>;
      drums: Record<string, { stereo: boolean; elements: { mix: { mute: boolean } }[] } | null>;
      /** The imported drum kit of each track (#40). */
      kits: Record<string, string | null>;
    };
    __engineLanes: {
      audio: {
        lanes: {
          id: string;
          name: string;
          mute: boolean;
          filter: string;
          semitones: number;
          /** Shown under the tabs in the continuous view (off by default). */
          shownInScore?: boolean;
          /** A MIDI lane (ADR 0006) and its sound. */
          kind?: "midi";
          instrument?: { type: string };
          clips: {
            startMs: number;
            take: number;
            midi?: { takes: { notes: unknown[] }[] };
          }[];
        }[];
        sources: { id: string; name: string; embedded: boolean }[];
        sync: { bar: number; ms: number }[];
      };
      sync: { tick: number; ms: number }[];
    } | null;
    __engineSources: Record<string, { type: string; path?: string; entry?: string }>;
    /** MIDI input fakes (e2e/tauri-mock.js): devices, what a recording returns, what was sent. */
    __midiDevices?: {
      name: string;
      connected: boolean;
      settings: { pads: unknown[]; padNotes?: number[] };
    }[];
    __midiRecorded?: { ms: number; status: number; d1: number; d2: number }[];
    __midiRecording?: boolean;
    /** `midi://recorded` batches the mock sends after `midi_record_start`. */
    __midiStream?: { events: { ms: number; status: number; d1: number; d2: number }[] }[];
    __midiArmed?: string | null;
    __midiPanics?: number;
    __midiInjected?: number[][];
    __midiLive?: { lane: string; messages: number[][] }[];
    /** The commands the audio engine was sent (`audio_transport`). */
    __engineTransport?: { type: string; [key: string]: unknown }[];
    /** Practice together sends audio files: the bytes this computer has (by id) and what arrived. */
    __sourceBytes?: Record<string, Uint8Array>;
    __receivedFiles?: Record<string, number[]>;
    __staged?: Record<string, { size: number; bytes: number[] }>;
    __extracted?: { source: string; path: string; asWav: boolean };
    __projectSettings: Record<
      string,
      { version?: number; audio?: { lanes: { name: string }[]; sources: { embedded: boolean }[] } }
    >;
    __engineMonitor?: {
      params: { enabled: boolean };
      device: string | null;
      channel: number | null;
    } | null;
    __meters: { tracks: number[]; master: number; drums?: number[][]; backing?: number };
    __saveResult: string | null;
    __recent: string[];
    /** When each recent song was last used, by path (#275). */
    __recentTimes: Record<string, number>;
    /** The starred songs (#279). */
    __favourites: ({ kind: "tab"; path: string } | { kind: "stem"; id: string })[];
    __pendingOpen: string[];
    /** Usage counter settings (#99): `available` simulates a release build. */
    __usage: { enabled: boolean; available: boolean; noticeSeen: boolean };
    /** Crash report settings: `available` simulates a build with a core Sentry DSN. */
    __crashReports: { enabled: boolean; available: boolean };
    /** Whether Smart Beat opens MIDI files by default (#288); `makes` counts Make default. */
    __midiDefault: {
      supported: boolean;
      isDefault: boolean | null;
      opensSettings: boolean;
      error: string | null;
      makes: number;
    };
    /** Development builds only: a stand-in for the UI's Sentry DSN (no real project). */
    __sentryTestDsn?: string;
    __written: Map<string, Uint8Array>;
    __mixes: Map<string, MixerSettings>;
    __ipcCalls: { cmd: string; args: unknown }[];
    __menuState: MenuState | null;
    /** The update the mocked updater plugin finds (none by default). */
    __update?: { version: string; body?: string } | null;
    __updateError?: { during: "check" | "install"; message: string } | null;
    /** Keeps the download open until `__releaseUpdate()` is called. */
    __updateHold?: boolean;
    __releaseUpdate?: () => void;
  }
}

const TAURI_MOCK = path.join(import.meta.dirname, "tauri-mock.js");
const PACKAGE_JSON = path.join(import.meta.dirname, "..", "package.json");

/** Guitar Pro files the mocked Rust core can "read" (generated by scripts/make-fixtures.mjs). */
export const FIXTURES_DIR = path.join(import.meta.dirname, "fixtures");

/** A song made for the tests: 4 tracks, 60 then 120 BPM, 12 seconds long. */
export const PRACTICE_SONG = "/Users/me/Music/practice-song.gp";

export const LICENSE_TEXT = "react 19.3.0 — MIT License\n\nPermission is hereby granted…\n";

/** Serves e2e/fixtures/ at /__e2e__/files/ for the mocked `read_score_file`. */
export async function serveFixtures(page: Page) {
  await page.route("**/__e2e__/files/*", async (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!);
    try {
      const body = await readFile(path.join(FIXTURES_DIR, path.basename(name)));
      await route.fulfill({ contentType: "application/octet-stream", body });
    } catch {
      await route.fulfill({ status: 404 });
    }
  });
}

export const test = base.extend<{ app: Page; firstLaunch: boolean }>({
  /** Start as a new install (no saved layout: #83). Otherwise both panels start open. */
  firstLaunch: [false, { option: true }],
  app: async ({ page, firstLaunch }, use) => {
    await page.addInitScript({ path: TAURI_MOCK });
    if (!firstLaunch) {
      // An existing user who has already seen What's new for this version: the dialog that an
      // update opens once would otherwise cover every test (tour.spec.ts sets its own state).
      const version = (JSON.parse(await readFile(PACKAGE_JSON, "utf8")) as { version: string })
        .version;
      await page.addInitScript((current) => {
        if (!localStorage.getItem("smart-beat:layout")) {
          localStorage.setItem(
            "smart-beat:layout",
            JSON.stringify({ mixer: true, inspector: true }),
          );
          if (!localStorage.getItem("smart-beat:tour")) {
            localStorage.setItem(
              "smart-beat:tour",
              JSON.stringify({ tours: { main: "skipped" }, hints: {}, lastSeenVersion: current }),
            );
          }
        }
      }, version);
    }
    // The default instrument sounds are the 15 MB FluidR3 set, which CI does not download and
    // which would slow every test down: serve Sonivox in its place, and let tests play with
    // Sonivox as before unless they pick one (soundfonts.spec.ts checks the default itself). A new
    // install is told apart by having no saved "smart-beat:" setting, so a first launch keeps the
    // default and only gets the stand-in file.
    await page.route("**/soundfont/FluidR3Mono_GM.sf3", async (route) => {
      try {
        await route.fulfill({ response: await page.request.get("/soundfont/sonivox.sf3") });
      } catch {
        // The test ended while the file was being fetched: nobody is waiting for it.
      }
    });
    if (!firstLaunch) {
      await page.addInitScript(() => {
        if (!localStorage.getItem("smart-beat:soundfont")) {
          localStorage.setItem("smart-beat:soundfont", "sonivox");
        }
      });
    }
    // The 3 s startup splash is tested in splash.spec.ts; elsewhere it would only slow tests down.
    await page.addInitScript(() => {
      (window as unknown as { __splashMinMs: number }).__splashMinMs = 0;
    });
    await serveFixtures(page);
    // The notice file is generated at package time; serve a stand-in.
    await page.route("**/third-party-licenses.txt", (route) =>
      route.fulfill({ contentType: "text/plain; charset=utf-8", body: LICENSE_TEXT }),
    );
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await use(page);
  },
});

/** Simulates a native menu click once the UI has subscribed to menu events. */
export async function emitMenuAction(page: Page, action: MenuAction) {
  await expect
    .poll(() => page.evaluate((a) => window.__emitMenuAction(a), action))
    .toBeGreaterThan(0);
}

/**
 * Simulates the OS dragging files onto the window (at `position` in CSS pixels, default
 * (100, 100)) and dropping them there. `hover` leaves the files over the window instead of
 * dropping them, for checking what the window shows while dragging.
 */
export async function dropFiles(
  page: Page,
  paths: string[],
  {
    position = { x: 100, y: 100 },
    hover = false,
  }: { position?: { x: number; y: number }; hover?: boolean } = {},
) {
  await expect
    .poll(() =>
      page.evaluate((payload) => window.__emitTauriEvent("tauri://drag-enter", payload), {
        paths,
        position,
      }),
    )
    .toBeGreaterThan(0);
  await page.evaluate((payload) => window.__emitTauriEvent("tauri://drag-over", payload), {
    position,
  });
  if (hover) return;
  await page.evaluate((payload) => window.__emitTauriEvent("tauri://drag-drop", payload), {
    paths,
    position,
  });
}

/** Waits until the score is drawn and the instrument sounds are loaded. */
export async function waitForScore(page: Page) {
  // Songs in hidden tabs stay loaded: look at the shown one.
  await expect(page.locator(".at-surface svg:visible").first()).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Rendering score…")).toHaveCount(0, { timeout: 45_000 });
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled({ timeout: 60_000 });
}

/** Opens a song through File › Open and the (mocked) native dialog. */
export async function openSong(page: Page, filePath = PRACTICE_SONG) {
  await page.evaluate((p) => (window.__dialogResult = p), filePath);
  await emitMenuAction(page, "open");
  await waitForScore(page);
}

/** The score region (the editor in edit mode). */
export const scoreRegion = (page: Page) => page.getByRole("region", { name: /^Score:/ });

/** Starts a new song with File › New: it opens in edit mode with the score focused. */
export async function newSong(page: Page) {
  await emitMenuAction(page, "new-song");
  await waitForScore(page);
  await waitForAnimations(page); // the palette slides in
  await expect(page.getByRole("toolbar", { name: "Edit" })).toBeVisible();
  await expect(scoreRegion(page)).toBeFocused();
}

/** Fret numbers drawn on the tab staves, in reading order. */
export async function tabNumbers(page: Page): Promise<string[]> {
  return scoreRegion(page)
    .locator(".at-surface svg text")
    .evaluateAll((texts) =>
      texts
        // Bar numbers are drawn in red.
        // Bar numbers are drawn in red (light) or salmon (dark).
        .filter((t) => !["#C80000", "#FF8A80"].includes(t.getAttribute("fill") ?? ""))
        .map((t) => t.textContent?.trim() ?? "")
        .filter((text) => /^\d+$/.test(text)),
    );
}

/** All text drawn in the score (titles, tuning, capo...). */
export async function scoreText(page: Page): Promise<string> {
  return scoreRegion(page)
    .locator(".at-surface svg text")
    .evaluateAll((texts) => texts.map((t) => t.textContent ?? "").join(" "));
}

/** The editor's status line ("Bar 1, beat 2 of 4, string 1 (E), fret 5, Quarter"). */
export async function editorStatus(page: Page): Promise<string> {
  return scoreRegion(page).evaluate(
    (region) =>
      document.getElementById(region.getAttribute("aria-describedby") ?? "")?.textContent ?? "",
  );
}

/** Waits until alphaTab has redrawn after an edit and the tab shows `numbers`. */
export async function expectTab(page: Page, numbers: string[]) {
  await expect.poll(() => tabNumbers(page), { timeout: 10_000 }).toEqual(numbers);
}

/**
 * Plays the song for a moment and stops it. The bar length check stays quiet while music is
 * written and speaks up when playback starts (#228).
 */
export async function playAndStop(page: Page) {
  const play = page.getByRole("button", { name: "Play" });
  await expect(play).toBeEnabled({ timeout: 30_000 });
  await play.click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(play).toBeVisible();
}

/** The 0:00 / 0:12 display, as seconds played. */
export async function playedSeconds(page: Page): Promise<number> {
  const text = (await page.getByRole("timer").textContent()) ?? "";
  const [minutes, seconds] = text.split("/")[0]!.trim().split(":").map(Number);
  return minutes! * 60 + seconds!;
}

/**
 * Key that moves focus to the next control. WebKit on macOS follows the OS
 * "keyboard navigation" setting, which is off by default: plain Tab only
 * reaches text fields there, Option+Tab reaches buttons and links (as in Safari).
 */
export function tabKey(browserName: string): string {
  return browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
}

/**
 * Waits for running transitions and animations to finish (e.g. colours after a
 * theme switch or a panel fading in). Endless ones, like spinners, are skipped.
 */
export async function waitForAnimations(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
        .map((a) => a.finished.catch(() => {})),
    ),
  );
}

/**
 * Runs axe-core against WCAG 2.2 A/AA rules and fails on any violation. With
 * `popup`, only that open popup (a menu or list) is scanned: popups are
 * rendered outside the page's landmarks by design, so the "region" rule
 * doesn't apply to them (the page itself is scanned without this option).
 */
export async function expectNoA11yViolations(page: Page, { popup }: { popup?: string } = {}) {
  // Colour contrast is only meaningful once colours have settled.
  await waitForAnimations(page);
  let builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
    "wcag22aa",
    "best-practice",
  ]);
  if (popup) builder = builder.include(popup).disableRules(["region"]);
  const results = await builder.analyze();
  const violations = results.violations.map(
    (v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(violations).toEqual([]);
}

export { expect };
