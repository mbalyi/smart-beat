import type { Page } from "@playwright/test";

import {
  editorStatus,
  emitMenuAction,
  expect,
  expectTab,
  newSong,
  openSong,
  scoreRegion,
  scoreText,
  tabNumbers,
  test,
  waitForAnimations,
} from "./fixtures";

/**
 * Clefs, double and dashed barlines and bar repeat signs from the Bar row of the edit palette
 * (#272), with the real alphaTab renderer and player.
 */

/** Bravura's bass clef and one-bar repeat sign, as alphaTab draws them in the score. */
const BASS_CLEF = String.fromCodePoint(0xe062);
const REPEAT_ONE_BAR = String.fromCodePoint(0xe500);

const sidebar = (app: Page) => app.getByRole("toolbar", { name: "Edit" });

/** Opens a box of the Bar row and picks one of its variants. */
async function pick(app: Page, cell: RegExp, group: string, name: string) {
  await sidebar(app).getByRole("button", { name: cell }).click();
  await app.getByRole("group", { name: group }).getByRole("button", { name, exact: true }).click();
}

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

test.describe("clefs, barlines and bar repeats (#272)", () => {
  test("writes a bass clef from the cursor's bar and undoes it", async ({ app }) => {
    await newSong(app);
    await expect(sidebar(app).getByRole("button", { name: "Clef, Treble clef" })).toBeVisible();

    await pick(app, /^Clef/, "Clef", "Bass clef");
    await expect(sidebar(app).getByRole("button", { name: "Clef, Bass clef" })).toBeVisible();
    await expect.poll(() => scoreText(app)).toContain(BASS_CLEF);
    await expect(app.getByRole("button", { name: "Undo Change clef" })).toBeEnabled();
    await expect(scoreRegion(app)).toBeFocused();

    // Pressing the clef that is on takes it off again.
    await pick(app, /^Clef/, "Clef", "Bass clef");
    await expect(sidebar(app).getByRole("button", { name: "Clef, Treble clef" })).toBeVisible();
    await emitMenuAction(app, "undo");
    await expect(sidebar(app).getByRole("button", { name: "Clef, Bass clef" })).toBeVisible();
    await emitMenuAction(app, "undo");
    await expect.poll(() => scoreText(app)).not.toContain(BASS_CLEF);
  });

  test("ends a bar with a double or dashed barline, kept in a saved .gp file", async ({ app }) => {
    const path = "/Users/me/Music/barlines.gp";
    await newSong(app);
    await app.keyboard.type("5");
    await expectTab(app, ["5"]);

    await pick(app, /^Barline/, "Barline", "Double barline");
    await expect(
      sidebar(app).getByRole("button", { name: "Barline, Double barline (on)" }),
    ).toBeVisible();
    await pick(app, /^Barline/, "Barline", "Dashed barline");
    await expect(
      sidebar(app).getByRole("button", { name: "Barline, Dashed barline (on)" }),
    ).toBeVisible();

    await app.evaluate((p) => (window.__saveResult = p), path);
    await emitMenuAction(app, "save-as");
    await expect.poll(() => app.evaluate((p) => window.__written.has(p), path)).toBe(true);
    await expect(app.getByText("Edited")).toBeHidden();

    await restart(app, path);
    await openSong(app, path);
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(sidebar(app)).toBeVisible();
    await waitForAnimations(app);
    await expect(
      sidebar(app).getByRole("button", { name: "Barline, Dashed barline (on)" }),
    ).toBeVisible();
  });

  test("repeats the previous bar after asking to replace its notes", async ({ app }) => {
    await newSong(app);
    await app.keyboard.type("5");
    await expectTab(app, ["5"]);

    // Bar 1 has no bar before it.
    await sidebar(app).getByRole("button", { name: "Bar repeat" }).click();
    const signs = app.getByRole("group", { name: "Bar repeat" });
    await expect(signs.getByRole("button", { name: "Repeat previous bar" })).toBeDisabled();
    await app.keyboard.press("Escape");
    await scoreRegion(app).focus();

    await app.keyboard.press("ControlOrMeta+ArrowRight");
    await expect.poll(() => editorStatus(app)).toMatch(/^Bar 2/);
    await app.keyboard.type("3");
    await expectTab(app, ["5", "3"]);

    await pick(app, /^Bar repeat/, "Bar repeat", "Repeat previous bar");
    const dialog = app.getByRole("alertdialog", { name: "Replace the notes with a bar repeat?" });
    await dialog.getByRole("button", { name: "Replace notes" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => scoreText(app)).toContain(REPEAT_ONE_BAR);
    await expect.poll(() => tabNumbers(app)).toEqual(["5"]);
    await expect(app.getByRole("button", { name: "Undo Add bar repeat" })).toBeEnabled();

    await emitMenuAction(app, "undo");
    await expect.poll(() => tabNumbers(app)).toEqual(["5", "3"]);
    await expect.poll(() => scoreText(app)).not.toContain(REPEAT_ONE_BAR);
  });
});
