import type { Page } from "@playwright/test";

import {
  editorStatus,
  emitMenuAction,
  expect,
  expectTab,
  newSong,
  openSong,
  scoreText,
  test,
} from "./fixtures";

/**
 * Mordents and turns from the edit palette (#276), with the real alphaTab renderer: the
 * Ornament box next to the Trill, one ornament per note, undo, and save and reopen.
 */

/** Bravura's code points of the four ornaments, as alphaTab draws them in the score. */
const UPPER_MORDENT = String.fromCodePoint(0xe56c);
const TURN = String.fromCodePoint(0xe567);

const effects = (app: Page) => app.getByRole("toolbar", { name: "Effects" });

/**
 * Restarts the app with the saved file kept on "disk" (as `drum-save-reopen.spec.ts` does): the
 * written bytes come back after a reload, as after quitting and starting the app again.
 */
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

/** Opens the Ornament box and picks one of its variants. */
async function pickOrnament(app: Page, name: string) {
  await effects(app)
    .getByRole("button", { name: /^Ornament/ })
    .click();
  await app
    .getByRole("group", { name: "Ornament" })
    .getByRole("button", { name, exact: true })
    .click();
}

test.describe("mordents and turns (#276)", () => {
  test("puts an ornament on the note, replaces it, takes it off and undoes", async ({ app }) => {
    await newSong(app);
    await app.keyboard.type("5");
    await expectTab(app, ["5"]);

    await pickOrnament(app, "Upper mordent");
    await expect.poll(() => scoreText(app)).toContain(UPPER_MORDENT);
    await expect.poll(() => editorStatus(app)).toContain("upper mordent");
    await expect(app.getByRole("button", { name: "Undo Add ornament" })).toBeEnabled();

    // One ornament per note: a turn replaces the mordent.
    await pickOrnament(app, "Turn");
    await expect.poll(() => scoreText(app)).toContain(TURN);
    await expect.poll(() => scoreText(app)).not.toContain(UPPER_MORDENT);
    await effects(app)
      .getByRole("button", { name: /^Ornament/ })
      .click();
    await expect(
      app
        .getByRole("group", { name: "Ornament" })
        .getByRole("button", { name: "Turn", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await app.keyboard.press("Escape");

    // Pressing the one that is on takes it off.
    await pickOrnament(app, "Turn");
    await expect.poll(() => scoreText(app)).not.toContain(TURN);

    await emitMenuAction(app, "undo");
    await expect.poll(() => scoreText(app)).toContain(TURN);
    await emitMenuAction(app, "undo");
    await expect.poll(() => scoreText(app)).toContain(UPPER_MORDENT);
  });

  test("keeps the ornament when the song is saved as .gp and opened again", async ({ app }) => {
    const path = "/Users/me/Music/ornaments.gp";
    await newSong(app);
    await app.keyboard.type("7");
    await expectTab(app, ["7"]);
    await pickOrnament(app, "Upper mordent");
    await expect.poll(() => scoreText(app)).toContain(UPPER_MORDENT);

    await app.evaluate((p) => (window.__saveResult = p), path);
    await emitMenuAction(app, "save-as");
    await expect.poll(() => app.evaluate((p) => window.__written.has(p), path)).toBe(true);
    await expect(app.getByText("Edited")).toBeHidden();

    await restart(app, path);
    await openSong(app, path);
    await expect.poll(() => scoreText(app)).toContain(UPPER_MORDENT);
  });
});
