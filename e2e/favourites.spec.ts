import type { Page } from "@playwright/test";

import features from "../src/lib/features.json" with { type: "json" };

import {
  emitMenuAction,
  expect,
  expectNoA11yViolations,
  newSong,
  openSong,
  PRACTICE_SONG,
  test,
  waitForAnimations,
} from "./fixtures";

/** Favourites on the start page, in the toolbar and in the File menu (#279). */

const STRUCTURE_SONG = "/Users/me/Music/structure-song.gp";
const STEM_ID = "favouritestem000";

/** The mocked stem library (see `window.__stems` in e2e/tauri-mock.js). */
type StemLibrary = { songs: Record<string, unknown>[]; clock: number };

type Favourite = { kind: "tab"; path: string } | { kind: "stem"; id: string };

/**
 * Restarts the app with this state in the mocked core (it lives in the page, so it is put back
 * after the mock on every load): recent songs, favourites, and separated songs in the library.
 */
async function restartWith(
  page: Page,
  state: { recent?: string[]; favourites?: Favourite[]; stems?: { name: string; id: string }[] },
) {
  await page.addInitScript((state) => {
    if (state.recent) window.__recent = state.recent;
    if (state.favourites) window.__favourites = state.favourites;
    const stems = (window as unknown as { __stems: StemLibrary }).__stems;
    for (const { name, id } of state.stems ?? []) {
      stems.songs.push({
        id,
        name,
        durationSeconds: 4,
        sampleRate: 44100,
        engine: "fast",
        strongDrums: false,
        stems: [
          { kind: "drums", bytes: 192044 },
          { kind: "other", bytes: 192044 },
        ],
        mono: false,
        skipped: [],
        pannedShare: 0.3,
        bytes: 384088,
        createdAtMs: (stems.clock += 1000),
        pinned: false,
        lastOpened: null,
        savedPath: null,
        hasOriginal: true,
      });
    }
  }, state);
  await page.reload();
}

const favouritesSection = (page: Page) =>
  page.getByRole("heading", { level: 2, name: "Favourites" }).locator("xpath=ancestor::section[1]");
const recentSection = (page: Page) =>
  page
    .getByRole("heading", { level: 2, name: "Recent songs" })
    .locator("xpath=ancestor::section[1]");

test.describe("Favourites (#279)", () => {
  test("a star on a Recent card adds the song to Favourites, above Recent songs", async ({
    app,
  }) => {
    await app.evaluate(
      ([a, b]) => {
        window.__recent = [a, b];
        return window.__emitTauriEvent("recent-changed", [a, b]);
      },
      [PRACTICE_SONG, STRUCTURE_SONG] as const,
    );
    await expect(recentSection(app)).toBeVisible();
    await expect(app.getByRole("heading", { name: "Favourites" })).toHaveCount(0);

    const star = recentSection(app).getByRole("button", {
      name: "Add structure-song.gp to Favourites",
    });
    await expect(star).toHaveAttribute("aria-pressed", "false");
    // The keyboard works: focus the star and press Space.
    await star.focus();
    await app.keyboard.press("Space");

    await expect(favouritesSection(app)).toBeVisible();
    expect(await app.evaluate(() => window.__favourites)).toEqual([
      { kind: "tab", path: STRUCTURE_SONG },
    ]);
    // Favourites come before Recent songs.
    const [favouritesTop, recentTop] = await Promise.all([
      favouritesSection(app).evaluate((el) => el.getBoundingClientRect().top),
      recentSection(app).evaluate((el) => el.getBoundingClientRect().top),
    ]);
    expect(favouritesTop).toBeLessThan(recentTop);
    // Every star of the song is on.
    await expect(
      app.getByRole("button", { name: "Remove structure-song.gp from Favourites" }),
    ).toHaveCount(2);

    // Unstarring empties the section, which goes away.
    await favouritesSection(app)
      .getByRole("button", { name: "Remove structure-song.gp from Favourites" })
      .click();
    await expect(app.getByRole("heading", { name: "Favourites" })).toHaveCount(0);
  });

  test("the toolbar star and File › Add to Favourites star the open tab", async ({ app }) => {
    await openSong(app);
    const star = app.getByRole("button", { name: "Add Practice Song to Favourites" });
    await expect(star).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => app.evaluate(() => window.__menuState?.favourite)).toBe(false);

    await emitMenuAction(app, "toggle-favourite");
    await expect(
      app.getByRole("button", { name: "Remove Practice Song from Favourites" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => app.evaluate(() => window.__menuState?.favourite)).toBe(true);

    await app.getByRole("button", { name: "Remove Practice Song from Favourites" }).click();
    expect(await app.evaluate(() => window.__favourites)).toEqual([]);
    await expect.poll(() => app.evaluate(() => window.__menuState?.favourite)).toBe(false);
  });

  test("a new, unsaved tab has no star and the menu item is off", async ({ app }) => {
    await newSong(app);
    await expect(app.getByTestId("favourite-button")).toHaveCount(0);
    await expect.poll(() => app.evaluate(() => window.__menuState?.favourite ?? null)).toBe(null);
  });

  test("Favourites persist, are never pushed out, and a missing file can be removed", async ({
    app,
  }) => {
    // Starred in an earlier session, and in Recent no more (ten other songs pushed them out).
    const others = Array.from({ length: 10 }, (_, i) => `/Users/me/Music/other-${i}.gp`);
    await restartWith(app, {
      recent: others,
      favourites: [
        { kind: "tab", path: PRACTICE_SONG },
        { kind: "tab", path: "/Users/me/Music/gone.gp" },
      ],
    });
    const section = favouritesSection(app);
    await expect(section).toBeVisible();
    await expect(section.getByRole("button", { name: /^practice-song\.gp/ })).toBeVisible();
    await expect(section.getByText("The file is missing")).toBeVisible();
    await section.getByRole("button", { name: "Remove gone.gp from Favourites" }).click();
    await expect(section.getByText("The file is missing")).toHaveCount(0);
    expect(await app.evaluate(() => window.__favourites)).toEqual([
      { kind: "tab", path: PRACTICE_SONG },
    ]);
  });

  test("Save As makes a new file that is not starred", async ({ app }) => {
    await openSong(app);
    await app.getByRole("button", { name: "Add Practice Song to Favourites" }).click();
    await app.evaluate(() => (window.__saveResult = "/Users/me/Music/copy.gp"));
    await emitMenuAction(app, "save-as");
    await expect
      .poll(() => app.evaluate(() => window.__written.has("/Users/me/Music/copy.gp")))
      .toBe(true);
    await expect(
      app.getByRole("button", { name: "Add Practice Song to Favourites" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(await app.evaluate(() => window.__favourites)).toEqual([
      { kind: "tab", path: PRACTICE_SONG },
    ]);
  });

  test("a separated song is starred on its card and on its page, and pinned", async ({ app }) => {
    test.skip(!features["stem-separation"], "stem-separation is off in src/lib/features.json");
    await restartWith(app, { stems: [{ name: "Starred Stems", id: STEM_ID }] });
    await recentSection(app)
      .getByRole("button", { name: "Add Starred Stems to Favourites" })
      .click();
    await expect(favouritesSection(app).getByText("Starred Stems")).toBeVisible();
    expect(
      await app.evaluate(
        (id) =>
          (window as unknown as { __stems: StemLibrary }).__stems.songs.find((s) => s.id === id)
            ?.pinned,
        STEM_ID,
      ),
    ).toBe(true);

    await favouritesSection(app)
      .getByRole("button", { name: /^Starred Stems/ })
      .click();
    await expect(app.getByRole("heading", { level: 1, name: "Starred Stems" })).toBeVisible();
    const pageStar = app.getByRole("button", { name: "Remove Starred Stems from Favourites" });
    await expect(pageStar).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => app.evaluate(() => window.__menuState?.favourite)).toBe(true);
    await pageStar.click();
    expect(await app.evaluate(() => window.__favourites)).toEqual([]);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`the start screen with Favourites has no WCAG violations in ${colorScheme} mode`, async ({
      app,
    }) => {
      await restartWith(app, {
        recent: [PRACTICE_SONG, STRUCTURE_SONG],
        favourites: [{ kind: "tab", path: PRACTICE_SONG }],
      });
      await app.emulateMedia({ colorScheme });
      const html = app.locator("html");
      if (colorScheme === "dark") await expect(html).toHaveClass(/dark/);
      else await expect(html).not.toHaveClass(/dark/);
      await expect(favouritesSection(app)).toBeVisible();
      await expect(recentSection(app)).toBeVisible();
      await waitForAnimations(app);
      await expectNoA11yViolations(app);
    });
  }
});
