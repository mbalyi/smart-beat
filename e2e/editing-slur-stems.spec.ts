import type { Page } from "@playwright/test";

import {
  emitMenuAction,
  expect,
  expectTab,
  newSong,
  openSong,
  scoreRegion,
  test,
  waitForAnimations,
} from "./fixtures";

/**
 * Slurs, chord ties and stem directions from the Rhythm rows of the edit palette (#273), with the
 * real alphaTab renderer: pressed state, undo, and save and reopen.
 */

const sidebar = (app: Page) => app.getByRole("toolbar", { name: "Edit" });
const cell = (app: Page, name: string) => sidebar(app).getByRole("button", { name, exact: true });

/** Restarts the app with the saved file kept on "disk" (see `drum-save-reopen.spec.ts`). */
async function restart(app: Page, path: string) {
  const bytes = await app.evaluate((p) => Array.from(window.__written.get(p) ?? []), path);
  expect(bytes.length).toBeGreaterThan(100);
  await app.addInitScript(
    ({ p, data }) => {
      window.__written.set(p, new Uint8Array(data));
    },
    { p: path, data: bytes },
  );
  await app.reload();
  await expect(app.getByRole("heading", { level: 1 })).toBeVisible();
}

/** Two notes on the top string of a new song (5 then 7), with the cursor back on the first. */
async function twoNotes(app: Page) {
  await newSong(app);
  await app.keyboard.type("5");
  await app.keyboard.press("ArrowRight");
  await app.keyboard.type("7");
  await expectTab(app, ["5", "7"]);
  await app.keyboard.press("ArrowLeft");
}

test.describe("slur, chord tie and stems (#273)", () => {
  test("slurs a note to the next one, and the second press takes it off", async ({ app }) => {
    await twoNotes(app);
    await expect(cell(app, "Slur")).toHaveAttribute("aria-pressed", "false");
    await cell(app, "Slur").click();
    await expect(cell(app, "Slur")).toHaveAttribute("aria-pressed", "true");
    await expect(app.getByRole("button", { name: "Undo Add slur" })).toBeEnabled();
    await expect(scoreRegion(app)).toBeFocused();

    // The note the slur leads to is under it too.
    await app.keyboard.press("ArrowRight");
    await expect(cell(app, "Slur")).toHaveAttribute("aria-pressed", "true");
    await cell(app, "Slur").click();
    await expect(cell(app, "Slur")).toHaveAttribute("aria-pressed", "false");

    await emitMenuAction(app, "undo");
    await expect(cell(app, "Slur")).toHaveAttribute("aria-pressed", "true");
  });

  test("ties the whole chord to the beat before and unties it", async ({ app }) => {
    await newSong(app);
    await app.keyboard.type("3");
    await app.keyboard.press("ArrowDown");
    await app.keyboard.type("5");
    await expectTab(app, ["3", "5"]);
    await app.keyboard.press("ArrowRight");

    await cell(app, "Tie whole chord").click();
    await expect(cell(app, "Tie whole chord")).toHaveAttribute("aria-pressed", "true");
    // The beat now holds both notes, tied: the Tie cell shows it too.
    await expect(cell(app, "Tie")).toHaveAttribute("aria-pressed", "true");
    await expect(app.getByRole("button", { name: "Undo Tie chord" })).toBeEnabled();

    await cell(app, "Tie whole chord").click();
    await expect(cell(app, "Tie whole chord")).toHaveAttribute("aria-pressed", "false");
    await expect(cell(app, "Tie")).toHaveAttribute("aria-pressed", "false");
    await emitMenuAction(app, "undo");
    await expect(cell(app, "Tie whole chord")).toHaveAttribute("aria-pressed", "true");
  });

  test("points a stem down, back to automatic, and keeps it in a saved .gp file", async ({
    app,
  }) => {
    const path = "/Users/me/Music/stems.gp";
    await twoNotes(app);
    await cell(app, "Stem down").click();
    await expect(cell(app, "Stem down")).toHaveAttribute("aria-pressed", "true");
    await expect(cell(app, "Stem up")).toHaveAttribute("aria-pressed", "false");
    await cell(app, "Stem down").click();
    await expect(cell(app, "Stem down")).toHaveAttribute("aria-pressed", "false");
    await expect(app.getByRole("button", { name: "Undo Automatic stems" })).toBeEnabled();
    await cell(app, "Stem down").click();
    await cell(app, "Slur").click();

    await app.evaluate((p) => (window.__saveResult = p), path);
    await emitMenuAction(app, "save-as");
    await expect.poll(() => app.evaluate((p) => window.__written.has(p), path)).toBe(true);
    await expect(app.getByText("Edited")).toBeHidden();

    await restart(app, path);
    await openSong(app, path);
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(sidebar(app)).toBeVisible();
    await waitForAnimations(app);
    await scoreRegion(app).focus();
    // The cursor opens on bar 1, beat 1: the note with the stem down and the slur.
    await expect(cell(app, "Stem down")).toHaveAttribute("aria-pressed", "true");
    await expect(cell(app, "Slur")).toHaveAttribute("aria-pressed", "true");
  });
});
