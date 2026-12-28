import type { Page } from "@playwright/test";

import { expect, openSong, scoreRegion, test, waitForAnimations } from "./fixtures";

/** Centres of the tab numbers drawn for the shown track, in score order. */
async function tabNoteCenters(app: Page) {
  return scoreRegion(app)
    .locator(".at-surface svg text")
    .evaluateAll((texts) =>
      texts
        .filter(
          (t) =>
            !["#C80000", "#FF8A80"].includes(t.getAttribute("fill") ?? "") &&
            /^\d+$/.test(t.textContent?.trim() ?? ""),
        )
        .map((el) => {
          const text = el as SVGTextElement;
          const svg = text.ownerSVGElement!.getBoundingClientRect();
          const box = text.getBBox();
          return { x: svg.x + box.x + box.width / 2, y: svg.y + box.y + box.height / 2 };
        }),
    );
}

async function drag(app: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await app.mouse.move(from.x, from.y);
  await app.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await app.mouse.move(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
  }
  await app.mouse.up();
}

/** alphaTab's highlight of a range dragged outside edit mode. */
const highlight = (app: Page) => app.locator(".at-selection div");

/** Shift+click selects a range outside edit mode, for copying and looping (#92). */
test.describe("Shift selection (#92)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Shift+click selects a range that the menu can loop and copy", async ({ app }) => {
    await openSong(app);
    const notes = await tabNoteCenters(app);
    await app.mouse.click(notes[1]!.x, notes[1]!.y);
    await app.keyboard.down("Shift");
    await app.mouse.click(notes[9]!.x, notes[9]!.y);
    await app.keyboard.up("Shift");
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);

    await app.mouse.click(notes[5]!.x, notes[5]!.y, { button: "right" });
    await expect(app.getByRole("menuitem", { name: "Copy", exact: true })).toBeVisible();
    await expect(app.getByRole("menuitem", { name: "Cut", exact: true })).toBeDisabled();
    await expect(app.getByRole("menuitem", { name: "Delete", exact: true })).toBeDisabled();
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0); // stays

    await app.getByRole("menuitem", { name: "Loop Selection" }).click();
    await expect(app.getByRole("spinbutton", { name: "Loop from bar" })).toHaveValue("1");
    await expect(app.getByRole("spinbutton", { name: "Loop to bar" })).toHaveValue("3");
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);
  });

  test("shows only the editor's selection in edit mode, also while it plays (#228)", async ({
    app,
  }) => {
    await openSong(app);
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForAnimations(app); // the palette slides in and moves the score
    const notes = await tabNoteCenters(app);
    await app.mouse.click(notes[1]!.x, notes[1]!.y);
    await app.keyboard.down("Shift");
    await app.mouse.click(notes[9]!.x, notes[9]!.y);
    await app.keyboard.up("Shift");
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);

    // Shift+click must not select the notation's glyphs as text (painted blue by the browser).
    const selectedText = () => app.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(await selectedText()).toBe("");
    expect(
      await scoreRegion(app)
        .locator(".score-paper")
        .evaluate((el) => getComputedStyle(el).userSelect),
    ).toBe("none");

    // Looping the selection while it plays: alphaTab's own range highlight stays hidden.
    await app.getByRole("button", { name: "Loop" }).click();
    await app.getByRole("button", { name: "Play" }).click();
    await expect(app.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(scoreRegion(app)).toHaveAttribute("data-playing", "true");
    await expect(highlight(app)).not.toHaveCount(0);
    for (const box of await highlight(app).all()) await expect(box).toBeHidden();
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);
    await app.getByRole("button", { name: "Pause" }).click();
  });
});

/** A mouse selection stays after the button is released (#53). */
test.describe("drag selection (#53)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("keeps a multi-bar selection after the mouse is released", async ({ app }) => {
    await openSong(app);
    const notes = await tabNoteCenters(app);
    await drag(app, notes[1]!, notes[9]!); // bar 1 to bar 3

    // Give alphaTab and the practice state time to settle: it must still be there.
    await app.waitForTimeout(600);
    await expect(highlight(app)).not.toHaveCount(0);

    // The same beats are selected for editing.
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);
    // One rectangle per system row, not one per beat: none sits on top of another.
    const rects = await app
      .getByTestId("edit-selection")
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
    expect(rects.length).toBeGreaterThanOrEqual(1);
    expect(rects.length).toBeLessThanOrEqual(3);
    const sorted = [...rects].sort((a, b) => a.y - b.y);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i]!.y).toBeGreaterThanOrEqual(sorted[i - 1]!.y + sorted[i - 1]!.height - 1);
    }
  });

  test("keeps a partial selection of a few notes, and Escape clears it", async ({ app }) => {
    await openSong(app);
    const notes = await tabNoteCenters(app);
    await drag(app, notes[0]!, notes[2]!); // three notes of bar 1
    await app.waitForTimeout(600);
    await expect(highlight(app)).not.toHaveCount(0);

    await app.keyboard.press("Escape");
    await expect(highlight(app)).toHaveCount(0);
  });

  test("keeps the selection in edit mode, and a click elsewhere clears it", async ({ app }) => {
    await openSong(app);
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForAnimations(app); // the palette slides in and moves the score
    const notes = await tabNoteCenters(app);
    await drag(app, notes[1]!, notes[6]!);
    await app.waitForTimeout(600);
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);

    await app.mouse.click(notes[10]!.x, notes[10]!.y);
    await expect(app.getByTestId("edit-selection")).toHaveCount(0);
  });
});
