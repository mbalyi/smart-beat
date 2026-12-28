import type { Page } from "@playwright/test";

import {
  emitMenuAction,
  expect,
  expectNoA11yViolations,
  newSong,
  openSong,
  test,
} from "./fixtures";

/**
 * Quitting with unsaved tabs (#280). The core holds File › Quit, Cmd+Q, the close button and the
 * Dock's Quit and asks the UI (`app://quit-requested`); the UI lists the unsaved tabs and answers
 * with `confirm_quit`. The mock records what the UI did in `window.__quit`.
 */

/** Asks to quit the way the core does, once the UI listens (it arms the guard then). */
async function requestQuit(app: Page) {
  await expect.poll(() => app.evaluate(() => window.__quit.armed)).toBe(true);
  await expect.poll(() => app.evaluate(() => window.__emitQuitRequested())).toBeGreaterThan(0);
}

const confirmed = (app: Page) => app.evaluate(() => window.__quit.confirmed);
const quitDialog = (app: Page) => app.getByRole("dialog", { name: "Unsaved changes" });

/** A new song with one note: a tab with unsaved changes. */
async function editedNewSong(app: Page) {
  await newSong(app);
  await app.keyboard.press("4");
  await expect(app.getByText("Edited")).toBeVisible();
}

test.describe("quitting with unsaved tabs (#280)", () => {
  test("quits at once when no tab has unsaved changes", async ({ app }) => {
    await openSong(app);
    await requestQuit(app);
    await expect.poll(() => confirmed(app)).toBe(1);
    await expect(quitDialog(app)).toHaveCount(0);
  });

  test("lists the unsaved tabs; Cancel keeps the app open", async ({ app }) => {
    await editedNewSong(app);
    await requestQuit(app);
    const dialog = quitDialog(app);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("unsaved-changes-logo")).toBeVisible();
    await expect(dialog.getByRole("list", { name: "Tabs with unsaved changes" })).toContainText(
      "Untitled",
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(await confirmed(app)).toBe(0);
    await expect(app.getByText("Edited")).toBeVisible();
  });

  test("Discard all quits without saving", async ({ app }) => {
    await editedNewSong(app);
    // A second tab, edited too: typed once its score is ready and focused.
    await newSong(app);
    await expect(
      app.getByRole("navigation", { name: "Open songs" }).getByRole("listitem"),
    ).toHaveCount(2);
    await app.keyboard.press("5");
    await expect(
      app
        .getByRole("navigation", { name: "Open songs" })
        .getByRole("button", { name: /^(?!Close ).*\(edited\)$/ }),
    ).toHaveCount(2);
    await requestQuit(app);
    const dialog = quitDialog(app);
    await expect(dialog.getByRole("listitem")).toHaveCount(2);
    await dialog.getByRole("button", { name: "Discard all" }).click();
    await expect.poll(() => confirmed(app)).toBe(1);
    expect(await app.evaluate(() => window.__written.size)).toBe(0);
  });

  test("Save writes the tab, then quits", async ({ app }) => {
    await editedNewSong(app);
    await app.evaluate(() => (window.__saveResult = "/Users/me/Music/quit.gp"));
    await requestQuit(app);
    await quitDialog(app).getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(() => app.evaluate(() => window.__written.has("/Users/me/Music/quit.gp")))
      .toBe(true);
    await expect.poll(() => confirmed(app)).toBe(1);
  });

  test("cancelling Save As keeps the app open with the tab unsaved", async ({ app }) => {
    await editedNewSong(app);
    await app.evaluate(() => (window.__saveResult = null)); // Save As is cancelled
    await requestQuit(app);
    await quitDialog(app).getByRole("button", { name: "Save “Untitled”" }).click();
    await expect(quitDialog(app)).toBeHidden();
    await expect
      .poll(() => app.evaluate(() => window.__ipcCalls.some((c) => c.cmd === "plugin:dialog|save")))
      .toBe(true);
    // Give the save a moment to give up, then check nothing quit.
    await app.waitForTimeout(500);
    expect(await confirmed(app)).toBe(0);
    await expect(app.getByText("Edited")).toBeVisible();
  });

  test("Discard on one tab closes it; the last tab settled quits", async ({ app }) => {
    await editedNewSong(app);
    await requestQuit(app);
    await quitDialog(app)
      .getByRole("button", { name: "Discard the changes to “Untitled”" })
      .click();
    await expect.poll(() => confirmed(app)).toBe(1);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`the quit dialog has no WCAG violations in ${colorScheme} mode`, async ({ app }) => {
      await app.emulateMedia({ colorScheme });
      await editedNewSong(app);
      await requestQuit(app);
      await expect(quitDialog(app)).toBeVisible();
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });
    });
  }
});
