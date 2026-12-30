import type { Page } from "@playwright/test";

import { emitMenuAction, expect, expectNoA11yViolations, test } from "./fixtures";

/** Report a bug (docs/feedback.md, #267). The core is simulated: nothing reaches the network. */

async function openFromHelp(app: Page) {
  await app.getByRole("button", { name: "Help" }).click();
  await app.getByRole("menuitem", { name: "Report a Bug" }).click();
  // A menu that is still fading out hands the focus back to Help, and the tooltip that opens
  // there takes the next Escape.
  await expect(app.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(0);
  return app.getByRole("dialog", { name: "Report a bug" });
}

async function describeProblem(app: Page) {
  const dialog = app.getByRole("dialog");
  await dialog.getByLabel("Title").fill("No sound after unplugging");
  await dialog.getByLabel("What happened").fill("Playback stays silent until a restart.");
  await dialog.getByRole("button", { name: "Review" }).click();
  await expect(dialog.getByRole("checkbox", { name: /App version/ })).toBeChecked();
  return dialog;
}

test.describe("Report a bug", () => {
  test("sends what the user reviewed and links the issue", async ({ app }) => {
    await openFromHelp(app);
    const dialog = await describeProblem(app);
    expect(await app.evaluate(() => window.__bugReports)).toBeUndefined();
    await dialog.getByRole("checkbox", { name: /Installed with/ }).click();
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(app.getByRole("link", { name: "View the issue" })).toBeVisible();

    const sent = await app.evaluate(() => window.__bugReports!);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toBe("No sound after unplugging");
    expect(sent[0]!.diagnostics).toHaveProperty("version");
    expect(sent[0]!.diagnostics).not.toHaveProperty("installer");
  });

  test("offers the browser when the report cannot be sent", async ({ app }) => {
    await app.evaluate(() => {
      window.__bugReportAnswer = { status: "unavailable" };
    });
    await emitMenuAction(app, "report-bug");
    const dialog = await describeProblem(app);
    await dialog.getByRole("button", { name: "Send" }).click();
    // Seen without scrolling for it.
    await expect(dialog.getByRole("button", { name: "Open in browser" })).toBeInViewport();
    await dialog.getByRole("button", { name: "Open in browser" }).click();
    await expect
      .poll(() => app.evaluate(() => window.__bugReportPages?.[0]?.body ?? ""))
      .toContain("### What happened");
  });

  test("Escape asks before it throws away a typed report", async ({ app }) => {
    const dialog = await openFromHelp(app);
    const title = dialog.getByLabel("Title");
    await title.fill("Half a report");
    await app.keyboard.press("Escape");
    const ask = app.getByRole("alertdialog", { name: "Discard your report?" });
    await expect(ask.getByRole("button", { name: "Keep writing" })).toBeFocused();
    await app.keyboard.press("Enter");
    // Until the question has faded out it still takes the next Escape.
    await expect(ask).toHaveCount(0);
    await expect(title).toBeFocused();
    await expect(title).toHaveValue("Half a report");
    await app.keyboard.press("Escape");
    await ask.getByRole("button", { name: "Discard" }).click();
    await expect(app.getByRole("dialog")).toHaveCount(0);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`has no WCAG violations in ${colorScheme} mode`, async ({ app }) => {
      await app.emulateMedia({ colorScheme });
      await openFromHelp(app);
      await expectNoA11yViolations(app, { popup: '[role="dialog"]' });
      await describeProblem(app);
      await expectNoA11yViolations(app, { popup: '[role="dialog"]' });
      await app.getByRole("button", { name: "Send" }).click();
      await expect(app.getByRole("link", { name: "View the issue" })).toBeVisible();
      await expectNoA11yViolations(app, { popup: '[role="dialog"]' });
    });
  }

  test("shows a failure in the smallest window", async ({ app }) => {
    await app.setViewportSize({ width: 480, height: 360 });
    await app.evaluate(() => {
      window.__bugReportAnswer = { status: "unavailable" };
    });
    await emitMenuAction(app, "report-bug");
    const dialog = await describeProblem(app);
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByRole("button", { name: "Open in browser" })).toBeInViewport();
  });

  for (const viewport of [
    { width: 375, height: 812 },
    { width: 768, height: 1024 },
  ]) {
    test(`fits a ${viewport.width}x${viewport.height} window`, async ({ app }) => {
      await app.setViewportSize(viewport);
      await emitMenuAction(app, "report-bug");
      const dialog = app.getByRole("dialog");
      await expect(dialog.getByRole("button", { name: "Review" })).toBeInViewport();
      const box = (await dialog.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
    });
  }
});
