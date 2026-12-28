import type { Page } from "@playwright/test";

import { expect, expectNoA11yViolations, test } from "./fixtures";

/** "Open MIDI files with Smart Beat?" (#288): asked once, and the Settings switch shows the state. */

const PROMPT_KEY = "smart-beat:midi-default-prompt";

/**
 * Starts again as a build where Smart Beat is not the default app for MIDI files. The daily update
 * check is marked as done, so the question does not wait for it.
 */
async function startNotDefault(page: Page, { opensSettings = false } = {}) {
  await page.addInitScript((windows) => {
    window.__midiDefault = {
      supported: true,
      isDefault: false,
      opensSettings: windows,
      error: null,
      makes: 0,
    };
    localStorage.setItem("smart-beat:last-update-check", String(Date.now()));
  }, opensSettings);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const prompt = (page: Page) =>
  page.getByRole("dialog", { name: "Open MIDI files with Smart Beat?" });

test.describe("Open MIDI files with Smart Beat (#288)", () => {
  test("is not asked when Smart Beat already opens MIDI files", async ({ app }) => {
    await app.waitForTimeout(2500);
    await expect(prompt(app)).toBeHidden();
    expect(await app.evaluate(() => window.__midiDefault.makes)).toBe(0);
  });

  test("asks once, and remembers Not now after a restart", async ({ app }) => {
    await startNotDefault(app);
    const dialog = prompt(app);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("midi-default-logo")).toHaveAttribute("alt", "");
    await dialog.getByRole("button", { name: "Not now" }).click();
    await expect(dialog).toBeHidden();
    expect(await app.evaluate((key) => localStorage.getItem(key), PROMPT_KEY)).toBe("not-now");

    await app.reload();
    await expect(app.getByRole("heading", { level: 1 })).toBeVisible();
    await app.waitForTimeout(2500);
    await expect(prompt(app)).toBeHidden();
    expect(await app.evaluate(() => window.__midiDefault.makes)).toBe(0);
  });

  test("Make default makes Smart Beat the default, and Settings shows it", async ({ app }) => {
    await startNotDefault(app);
    const dialog = prompt(app);
    await dialog.getByRole("button", { name: "Make default" }).click();
    await expect(dialog).toBeHidden();
    expect(await app.evaluate(() => window.__midiDefault.makes)).toBe(1);

    await app.getByRole("button", { name: "Help" }).click();
    await app.getByRole("menuitem", { name: "Settings" }).click();
    const settings = app.getByRole("dialog", { name: "Settings" });
    const toggle = settings.getByRole("switch", { name: "Open MIDI files with Smart Beat" });
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAccessibleDescription(/another app/);
  });

  test("the Settings switch makes Smart Beat the default later", async ({ app }) => {
    await startNotDefault(app);
    await prompt(app).getByRole("button", { name: "Not now" }).click();

    await app.getByRole("button", { name: "Help" }).click();
    await app.getByRole("menuitem", { name: "Settings" }).click();
    const settings = app.getByRole("dialog", { name: "Settings" });
    const toggle = settings.getByRole("switch", { name: "Open MIDI files with Smart Beat" });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    expect(await app.evaluate(() => window.__midiDefault.makes)).toBe(1);
  });

  test("on Windows, says that Make default opens Default apps", async ({ app }) => {
    await startNotDefault(app, { opensSettings: true });
    const dialog = prompt(app);
    await expect(dialog.getByText(/Windows asks you to choose Smart Beat yourself/)).toBeVisible();
    await dialog.getByRole("button", { name: "Make default" }).click();
    await expect(dialog).toBeHidden();
    expect(await app.evaluate(() => window.__midiDefault.makes)).toBe(1);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`has no WCAG violations in ${colorScheme} mode`, async ({ app }) => {
      await app.emulateMedia({ colorScheme });
      await startNotDefault(app);
      await expect(prompt(app)).toBeVisible();
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });

      // With the error shown too.
      await app.evaluate(() => (window.__midiDefault.error = "The system said no"));
      await prompt(app).getByRole("button", { name: "Make default" }).click();
      await expect(prompt(app).getByRole("alert")).toContainText("The system said no");
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });
    });
  }
});
