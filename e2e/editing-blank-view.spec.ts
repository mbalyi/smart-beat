import type { Page } from "@playwright/test";

import {
  PRACTICE_SONG,
  emitMenuAction,
  expect,
  expectNoA11yViolations,
  openSong,
  playAndStop,
  scoreRegion,
  test,
  waitForScore,
} from "./fixtures";

/**
 * Every track can be hidden in the continuous view (#269): the eye of the last visible track works
 * too, the view is left blank with a note on how to show a track, and editing stops. Playback goes
 * on, the Page layout shows the selected track, and the blank view is saved with the song.
 */

const STRUCTURE_SONG = "/Users/me/Music/structure-song.gp";

const mixer = (page: Page) => page.getByRole("region", { name: "Tracks and mixer" });
const eye = (page: Page, track: string) =>
  mixer(page).getByRole("button", { name: `Visible: ${track}` });
const blankRegion = (page: Page) => page.getByRole("region", { name: "Score: no tracks shown" });
const tabBar = (page: Page) => page.getByRole("navigation", { name: "Open songs" });

/** The track names drawn at the left of the staves, top to bottom. */
const drawnOrder = (page: Page) =>
  page.locator(".at-surface svg:visible text").evaluateAll((texts) =>
    texts
      .filter((t) => ["Guitar", "Bass", "Drums", "Piano"].includes(t.textContent?.trim() ?? ""))
      .map((t) => ({ name: t.textContent!.trim(), top: t.getBoundingClientRect().top }))
      .sort((a, b) => a.top - b.top)
      .map((t) => t.name),
  );

/** The practice song in the continuous layout with every track hidden. */
async function openBlank(app: Page) {
  await openSong(app);
  await app.getByRole("radio", { name: "Continuous" }).click();
  await waitForScore(app);
  await eye(app, "Guitar").click();
  await expect(blankRegion(app)).toBeVisible();
}

/**
 * Opens a song that may open blank: `openSong` waits for a drawn staff, which a blank view hides,
 * so this only waits for the rendering to end and the player to be ready.
 */
async function openMaybeBlank(app: Page, filePath = PRACTICE_SONG) {
  await app.evaluate((p) => (window.__dialogResult = p), filePath);
  await emitMenuAction(app, "open");
  await expect(app.getByText("Rendering score…")).toHaveCount(0, { timeout: 45_000 });
  await expect(app.getByRole("button", { name: "Play" })).toBeEnabled({ timeout: 60_000 });
}

/** Waits until the blank view is what is saved for the song (the app saves after a short delay). */
async function expectSavedBlank(app: Page, blank: boolean) {
  await expect
    .poll(() =>
      app.evaluate(() =>
        [...window.__mixes.values()].some((m) => !!(m as { tabsHidden?: boolean }).tabsHidden),
      ),
    )
    .toBe(blank);
}

test.describe("hiding every track in the continuous view (#269)", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("the eye of the only track blanks the view, says how to show one, and stops editing", async ({
    app,
  }) => {
    await openSong(app);
    await app.getByRole("radio", { name: "Continuous" }).click();
    await waitForScore(app);
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(scoreRegion(app)).toHaveAttribute("data-editing", "true");

    await expect(eye(app, "Guitar")).toBeEnabled();
    await eye(app, "Guitar").click();

    await expect(blankRegion(app)).toBeVisible();
    await expect(blankRegion(app)).not.toHaveAttribute("data-editing");
    const note = app.getByTestId("blank-view");
    await expect(note).toContainText("No track is shown");
    await expect(note).toContainText("Turn on a track's eye in the track list");
    for (const name of ["Guitar", "Bass", "Drums", "Piano"]) {
      await expect(eye(app, name)).toHaveAttribute("aria-pressed", "false");
    }
    // The staves take no room.
    await expect
      .poll(async () => (await app.locator("[data-tabs-hidden]").boundingBox())?.height ?? -1)
      .toBe(0);
    await expectNoA11yViolations(app);
  });

  test("a blank view refuses every edit, and playback still works", async ({ app }) => {
    await openBlank(app);

    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(app.getByText("Turn on a tab track to edit it")).toBeVisible();
    await expect(blankRegion(app)).not.toHaveAttribute("data-editing");

    // The edit shortcuts change nothing: there is nothing to undo afterwards.
    await blankRegion(app).focus();
    for (const key of ["5", "Delete", "ControlOrMeta+v", "ControlOrMeta+x"]) {
      await app.keyboard.press(key);
    }
    await expect(app.getByRole("button", { name: "Undo" })).toBeDisabled();

    await playAndStop(app);
  });

  test("tracks turned on afterwards stack in the order they were turned on", async ({ app }) => {
    await openBlank(app);

    await eye(app, "Drums").click();
    await expect(scoreRegion(app)).toHaveAccessibleName("Score: Drums");
    await expect(app.getByTestId("blank-view")).toHaveCount(0);
    await eye(app, "Bass").click();
    await waitForScore(app);

    await expect.poll(() => drawnOrder(app)).toEqual(["Drums", "Bass"]);
    await expect(eye(app, "Guitar")).toHaveAttribute("aria-pressed", "false");
  });

  test("with several tracks, hiding each of them leaves a blank view", async ({ app }) => {
    await openSong(app);
    await app.getByRole("radio", { name: "Continuous" }).click();
    await eye(app, "Drums").click();
    await eye(app, "Bass").click();
    await waitForScore(app);

    await eye(app, "Guitar").click();
    await eye(app, "Drums").click();
    await expect(scoreRegion(app)).toHaveAccessibleName("Score: Bass");
    await eye(app, "Bass").click();

    await expect(blankRegion(app)).toBeVisible();
    await expect(app.getByTestId("blank-view")).toBeVisible();
  });

  test("the Page layout shows the selected track and edits it; Continuous is blank again", async ({
    app,
  }) => {
    await openBlank(app);

    await app.getByRole("radio", { name: "Page" }).click();
    await waitForScore(app);
    await expect(scoreRegion(app)).toHaveAccessibleName("Score: Guitar");
    await expect(app.getByTestId("blank-view")).toHaveCount(0);
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(scoreRegion(app)).toHaveAttribute("data-editing", "true");

    await app.getByRole("radio", { name: "Continuous" }).click();
    await expect(blankRegion(app)).toBeVisible();
    await expect(blankRegion(app)).not.toHaveAttribute("data-editing");
  });

  test("the blank view survives switching tabs and closing and reopening the song", async ({
    app,
  }) => {
    await openBlank(app);
    await expectSavedBlank(app, true);

    // Another song in its own tab, then back.
    await openSong(app, STRUCTURE_SONG);
    await expect(tabBar(app).getByRole("listitem")).toHaveCount(2);
    await tabBar(app).getByRole("button", { name: "Practice Song", exact: true }).click();
    await expect(blankRegion(app)).toBeVisible();

    // Closed and opened again: still blank, in the continuous layout.
    await tabBar(app).getByRole("button", { name: "Close Practice Song" }).click();
    await openMaybeBlank(app);
    await expect(app.getByRole("radio", { name: "Continuous" })).toBeChecked();
    await expect(blankRegion(app)).toBeVisible();
    await expect(app.getByTestId("blank-view")).toBeVisible();
    await expect(eye(app, "Guitar")).toHaveAttribute("aria-pressed", "false");

    // A track turned on again is saved as shown.
    await eye(app, "Bass").click();
    await expect(scoreRegion(app)).toHaveAccessibleName("Score: Bass");
    await expectSavedBlank(app, false);
  });
});
