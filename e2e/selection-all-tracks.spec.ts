import type { Page } from "@playwright/test";

import {
  editorStatus,
  emitMenuAction,
  expect,
  newSong,
  openSong,
  scoreRegion,
  tabNumbers,
  test,
  waitForAnimations,
  waitForScore,
} from "./fixtures";

/**
 * Copy, cut and delete the selected time on all tracks (#278), from the selection's right-click
 * menu. The practice song has four 4/4 bars and four tracks: Guitar (four quarters a bar, tab
 * numbers 0 2 3 0), Bass (two halves, 0 0), Drums and Piano. Guitar and Bass are stacked here, so
 * their tab numbers are what is drawn; Drums and Piano stay hidden.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const mixer = (page: Page) => page.getByRole("region", { name: "Tracks and mixer" });
const GUITAR_BAR = 4;
const BASS_BAR = 2;

/** The practice song with Guitar and Bass stacked in the continuous view, in edit mode or not. */
async function openStacked(app: Page, { edit = true } = {}) {
  await openSong(app);
  await app.getByRole("radio", { name: "Continuous" }).click();
  await mixer(app).getByRole("button", { name: "Visible: Bass" }).click();
  await waitForScore(app);
  if (edit) {
    await app.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForAnimations(app);
    await expect(scoreRegion(app)).toBeFocused();
  }
}

/** Selects `beats` guitar beats from the start of bar `bar` (1-based) with Shift+Arrow. */
async function selectFrom(app: Page, bar: number, beats: number) {
  await toBar1(app);
  for (let i = 1; i < bar; i++) await app.keyboard.press("ControlOrMeta+ArrowRight");
  await expect.poll(() => editorStatus(app)).toMatch(new RegExp(`^Bar ${bar}, beat 1`));
  await app.keyboard.down("Shift");
  for (let i = 1; i < beats; i++) await app.keyboard.press("ArrowRight");
  await app.keyboard.up("Shift");
  await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);
}

/** Puts the cursor on the first beat of bar 1 (the score has no Home key). */
async function toBar1(app: Page) {
  await scoreRegion(app).focus();
  await app.keyboard.press("ArrowLeft"); // ends a selection
  for (let i = 0; i < 6; i++) await app.keyboard.press("ControlOrMeta+ArrowLeft");
  await expect.poll(() => editorStatus(app)).toMatch(/^Bar 1, beat 1/);
}

/** ⌘Z / Ctrl+Z: the desktop app undoes through the native Edit menu (Rust forwards the shortcut). */
const undo = (app: Page) => emitMenuAction(app, "undo");

/** Opens the score's right-click menu over the selection. */
async function openMenu(app: Page) {
  const box = (await scoreRegion(app).boundingBox())!;
  await app.mouse.click(box.x + 200, box.y + 120, { button: "right" });
  await expect(app.getByRole("menu", { name: "Score actions" })).toBeVisible();
}

const menuItem = (app: Page, name: string) => app.getByRole("menuitem", { name, exact: true });

/** Centres of the tab numbers drawn in the score, in score order (as in selection.spec.ts). */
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

test.describe("the selection on all tracks (#278)", () => {
  test("the menu offers the all-tracks actions next to the plain ones, with a one-time tip", async ({
    app,
  }) => {
    // Outside Edit Mode, a selection made with Shift+click (as in selection.spec.ts).
    await openSong(app);
    const notes = await tabNoteCenters(app);
    await app.mouse.click(notes[1]!.x, notes[1]!.y);
    await app.keyboard.down("Shift");
    await app.mouse.click(notes[9]!.x, notes[9]!.y);
    await app.keyboard.up("Shift");
    await expect(app.getByTestId("edit-selection")).not.toHaveCount(0);

    await app.mouse.click(notes[5]!.x, notes[5]!.y, { button: "right" });
    await expect(app.getByRole("menu", { name: "Score actions" })).toBeVisible();
    for (const name of ["Copy", "Copy all tracks"]) await expect(menuItem(app, name)).toBeEnabled();
    // Cut and Delete change the score: they need Edit Mode.
    for (const name of ["Cut", "Delete", "Cut all tracks", "Delete all tracks"]) {
      await expect(menuItem(app, name)).toBeDisabled();
    }
    // The tip shows once.
    const tip = app.getByText(/Copy all tracks, Cut all tracks and Delete all tracks work/);
    await expect(tip).toBeVisible();
    await app.keyboard.press("Escape");
    await expect
      .poll(() =>
        app.evaluate(
          () =>
            !!(
              JSON.parse(localStorage.getItem("smart-beat:tour") ?? "{}") as {
                hints?: Record<string, boolean>;
              }
            ).hints?.["all-tracks-clipboard"],
        ),
      )
      .toBe(true);
  });

  test("Cut all tracks leaves rests on every track, and one undo brings it all back", async ({
    app,
  }) => {
    await openStacked(app);
    const before = await tabNumbers(app);
    await selectFrom(app, 1, 4);

    await openMenu(app);
    await menuItem(app, "Cut all tracks").click();

    // Bar 1 of the guitar and of the bass is cut; the bars keep their place.
    await expect
      .poll(async () => (await tabNumbers(app)).length)
      .toBe(before.length - GUITAR_BAR - BASS_BAR);
    await expect(app.getByRole("button", { name: /^Undo/ })).toBeEnabled();

    await undo(app);
    await expect.poll(() => tabNumbers(app)).toEqual(before);
  });

  test("Delete all tracks leaves rests on every track; plain Delete only on the edited one", async ({
    app,
  }) => {
    await openStacked(app);
    const before = await tabNumbers(app);

    await selectFrom(app, 2, 4);
    await openMenu(app);
    await menuItem(app, "Delete").click();
    await expect.poll(async () => (await tabNumbers(app)).length).toBe(before.length - GUITAR_BAR);
    await undo(app);
    await expect.poll(() => tabNumbers(app)).toEqual(before);

    await selectFrom(app, 2, 4);
    await openMenu(app);
    await menuItem(app, "Delete all tracks").click();
    await expect
      .poll(async () => (await tabNumbers(app)).length)
      .toBe(before.length - GUITAR_BAR - BASS_BAR);
  });

  test("Copy all tracks and Paste put each track's music back on its own track, adding bars", async ({
    app,
  }) => {
    await openStacked(app);
    const before = await tabNumbers(app);
    // Bars 3 and 4 of every track.
    await selectFrom(app, 3, 8);
    await openMenu(app);
    await menuItem(app, "Copy all tracks").click();

    // Pasted from bar 4 on: bar 4 is written over, and a fifth bar is added for the rest.
    await toBar1(app);
    for (let i = 0; i < 3; i++) await app.keyboard.press("ControlOrMeta+ArrowRight");
    await expect.poll(() => editorStatus(app)).toMatch(/^Bar 4, beat 1/);
    await app.keyboard.press("ControlOrMeta+v");

    await expect
      .poll(async () => (await tabNumbers(app)).length)
      .toBe(before.length + GUITAR_BAR + BASS_BAR);
    await app.keyboard.press("ControlOrMeta+ArrowRight");
    await expect.poll(() => editorStatus(app)).toMatch(/^Bar 5/);

    // One undo step takes the paste and the added bar away.
    await undo(app);
    await expect.poll(() => tabNumbers(app)).toEqual(before);
  });

  test("pasting into a song with fewer tracks pastes the tracks it has and says how many were skipped", async ({
    app,
  }) => {
    await openStacked(app);
    await selectFrom(app, 1, 4);
    await openMenu(app);
    await menuItem(app, "Copy all tracks").click();

    // A new song has one guitar track.
    await newSong(app);
    const empty = (await tabNumbers(app)).length;
    await app.keyboard.press("ControlOrMeta+v");

    await expect(
      app.getByText("Pasted 1 of 4 tracks: this song has only 1, so 3 were skipped."),
    ).toBeVisible();
    await expect.poll(async () => (await tabNumbers(app)).length).toBe(empty + GUITAR_BAR);
  });
});
