import type { Page } from "@playwright/test";

import {
  PRACTICE_SONG,
  emitMenuAction,
  expect,
  openSong,
  scoreRegion,
  test,
  waitForScore,
} from "./fixtures";

/**
 * Audio lanes are unsaved changes of their tab (#280): adding audio turns Edit Mode on and marks
 * the tab, a score undo does not clear the mark, only Save stores the lanes (with their files),
 * and closing the tab asks first.
 */

// The track list, the score and the lanes together are taller than the default window.
test.use({ viewport: { width: 1280, height: 1000 } });

const laneRows = (app: Page) => app.locator("[data-testid^='lane-row-']");
/** The tab of the practice song, with its "(edited)" mark or without. */
const songTab = (app: Page) =>
  app.getByRole("navigation", { name: "Open songs" }).getByRole("button", {
    name: /^Practice Song( \(edited\))?$/,
  });

/** Opens the practice song with the native engine on (the lanes play there). */
async function openWithEngine(app: Page) {
  await openSong(app);
  await app.getByRole("switch", { name: "Native engine with effects" }).click();
  await expect(app.getByRole("button", { name: "Play" })).toBeEnabled({ timeout: 30_000 });
}

/** Opens `file` as a new lane from the Track menu (Import Audio). */
async function importLane(app: Page, file: string) {
  await app.evaluate((path) => (window.__dialogResult = path), file);
  await emitMenuAction(app, "import-audio-file");
  await expect(laneRows(app)).not.toHaveCount(0);
}

test.describe("audio lanes as unsaved changes (#280)", () => {
  test("a new lane turns on Edit Mode and marks the tab unsaved", async ({ app }) => {
    await openWithEngine(app);
    await expect(app.getByRole("toolbar", { name: "Edit" })).toHaveCount(0);
    await expect(songTab(app)).toHaveAccessibleName("Practice Song");

    await app.getByRole("button", { name: "New audio lane" }).click();

    await expect(laneRows(app)).toHaveCount(1);
    await expect(app.getByRole("toolbar", { name: "Edit" })).toBeVisible();
    await expect(app.getByText("Edited")).toBeVisible();
    await expect(songTab(app)).toHaveAccessibleName("Practice Song (edited)");
  });

  test("an imported file turns on Edit Mode too", async ({ app }) => {
    await openWithEngine(app);
    await importLane(app, "/Users/me/Music/take.mp3");
    await expect(app.getByRole("toolbar", { name: "Edit" })).toBeVisible();
    await expect(songTab(app)).toHaveAccessibleName("Practice Song (edited)");
  });

  test("a score undo back to the saved score keeps the lane changes unsaved", async ({ app }) => {
    await openWithEngine(app);
    await app.getByRole("button", { name: "New audio lane" }).click();
    await expect(scoreRegion(app)).toBeFocused();
    await app.keyboard.press("5");
    await emitMenuAction(app, "undo");
    // The score is as it was saved; the lane is not.
    await expect(laneRows(app)).toHaveCount(1);
    await expect(app.getByText("Edited")).toBeVisible();
    await expect(songTab(app)).toHaveAccessibleName("Practice Song (edited)");
  });

  test("Save stores the lanes with their audio, and reopening restores them", async ({ app }) => {
    await openWithEngine(app);
    await importLane(app, "/Users/me/Music/take.mp3");
    // The mixer keeps saving itself, without the lanes: only Save stores them.
    await expect
      .poll(() => app.evaluate(() => [...window.__mixes.values()].map((m) => m.audio ?? null)))
      .not.toEqual([]);
    expect(
      await app.evaluate(() => [...window.__mixes.values()].some((m) => m.audio !== undefined)),
    ).toBe(false);

    await emitMenuAction(app, "save");

    await expect
      .poll(() => app.evaluate((p) => window.__projectSettings[p], PRACTICE_SONG))
      .toMatchObject({ audio: { lanes: [{ name: "take" }], sources: [{ embedded: true }] } });
    await expect(app.getByText("Edited")).toHaveCount(0);
    await expect(songTab(app)).toHaveAccessibleName("Practice Song");

    // Closed without a question (nothing unsaved), then opened again: the lane is back.
    await app.getByRole("button", { name: "Close Practice Song" }).click();
    await expect(app.getByRole("alertdialog")).toHaveCount(0);
    await app.evaluate((p) => (window.__dialogResult = p), PRACTICE_SONG);
    await emitMenuAction(app, "open");
    await waitForScore(app);
    await expect(app.getByRole("button", { name: "Edit the lane take" })).toBeVisible();
  });

  test("closing the tab offers Save, Discard and Cancel; Discard drops the lanes", async ({
    app,
  }) => {
    await openWithEngine(app);
    await importLane(app, "/Users/me/Music/take.mp3");

    await app.getByRole("button", { name: /^Close Practice Song/ }).click();
    const ask = app.getByRole("alertdialog", { name: "Save your changes to “Practice Song”?" });
    await expect(ask).toBeVisible();
    for (const name of ["Cancel", "Discard", "Save"]) {
      await expect(ask.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toBeHidden();
    await expect(laneRows(app)).toHaveCount(1);

    await app.getByRole("button", { name: /^Close Practice Song/ }).click();
    await ask.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(app.getByRole("button", { name: "Open a tab" })).toBeVisible();

    // Opened again: the lane was discarded, not kept by the mixer's own saving.
    await openSong(app);
    await expect(laneRows(app)).toHaveCount(0);
  });

  test("closing the tab with Save stores the lanes, then closes it", async ({ app }) => {
    await openWithEngine(app);
    await importLane(app, "/Users/me/Music/take.mp3");
    await app.getByRole("button", { name: /^Close Practice Song/ }).click();
    const ask = app.getByRole("alertdialog", { name: /^Save your changes/ });
    await ask.getByRole("button", { name: "Save", exact: true }).click();
    await expect(app.getByRole("button", { name: "Open a tab" })).toBeVisible();
    await expect
      .poll(() =>
        app.evaluate((p) => window.__projectSettings[p]?.audio?.lanes.length, PRACTICE_SONG),
      )
      .toBe(1);
  });
});
