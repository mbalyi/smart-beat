import type { Page } from "@playwright/test";

import {
  PRACTICE_SONG,
  emitMenuAction,
  expect,
  expectNoA11yViolations,
  openSong,
  scoreRegion,
  test,
  waitForAnimations,
} from "./fixtures";

/**
 * Practice together (#277): a badge for each other player in the toolbar, and following one. The
 * other player is simulated by the page's Tauri mock (`window.__practiceTogether`), as in
 * practice-together-editing.spec.ts. Ann joins view-only (#271): she is seen and can be followed
 * all the same.
 */

const GUEST = "ann0000000000000";

async function fingerprint(app: Page): Promise<{ key: string; bars: number }> {
  return app.evaluate(async (path) => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: unknown })
      .__TAURI_INTERNALS__ as {
      invoke: (cmd: string, args: unknown) => Promise<ArrayBuffer>;
    };
    const bytes = new Uint8Array(await internals.invoke("read_score_file", { path }));
    const scoreModule = "/src/lib/score/score.ts";
    const printModule = "/src/lib/practice-together/fingerprint.ts";
    const { parseScore } = await import(/* @vite-ignore */ scoreModule);
    const { scoreFingerprint } = await import(/* @vite-ignore */ printModule);
    return scoreFingerprint(parseScore(bytes).score);
  }, PRACTICE_SONG);
}

type Edit = { k: string; [key: string]: unknown };

/** The `edit` messages the host sent, decoded. */
const edits = (app: Page): Promise<Edit[]> =>
  app.evaluate(
    () => window.__practiceTogether.sentOf("edit").map((m) => m.body) as unknown as Edit[],
  );

/** A frame from the guest: an edit message. */
const guestSays = (app: Page, body: Edit) =>
  app.evaluate((b) => window.__practiceTogether.frame({ type: "edit", body: b }), body);

/** Ann's cursor on a beat of a track (`t1` is the Bass, `t0` the Guitar). */
const annAt = (app: Page, track: string, bar: number, beat = 0) =>
  guestSays(app, {
    k: "presence",
    cur: { track, beat: `m${bar}:${track}.s0.v0.b${beat}`, string: 1 },
  });

/** Hosts a session, lets Ann in (view-only) and brings her up to date; the dialog is closed. */
async function hostWithAnn(app: Page) {
  await openSong(app);
  await emitMenuAction(app, "practice-together");
  const dialog = app.getByRole("dialog", { name: "Practice together" });
  await expect(dialog).toBeVisible();
  await waitForAnimations(app);
  await dialog.getByRole("button", { name: "Start a session" }).click();
  await expect(dialog.getByTestId("room-code")).toBeVisible();
  const score = await fingerprint(app);
  await app.evaluate(
    ([s, guest]) => {
      window.__practiceTogether.state("open");
      window.__practiceTogether.frame({
        type: "hello",
        name: "Ann",
        role: "guest",
        caps: ["transport", "tab", "edit"],
        score: s,
        guest,
      });
    },
    [score, GUEST] as const,
  );
  const card = app.getByRole("alertdialog", { name: "Let this player in?" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Let in" }).click();
  await expect
    .poll(async () => (await edits(app)).find((e) => e.k === "rights"))
    .toMatchObject({ canEdit: false, hello: true });
  await guestSays(app, { k: "since", seq: -1, key: score.key });
  await expect.poll(async () => (await edits(app)).some((e) => e.k === "live")).toBe(true);
  await app.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(dialog).toBeHidden();
}

const annBadge = (app: Page) => app.getByRole("button", { name: "Follow Ann" });
const followingAnn = (app: Page) => app.getByRole("status").filter({ hasText: "Following Ann" });

/** Ann is on the Bass, bar 4, and the host follows her. */
async function followAnn(app: Page) {
  await hostWithAnn(app);
  await annAt(app, "t1", 3);
  await annBadge(app).click();
  await expect(annBadge(app)).toHaveAttribute("aria-pressed", "true");
  await expect(followingAnn(app)).toBeVisible();
  await expect(scoreRegion(app)).toHaveAccessibleName("Score: Bass");
}

test.describe("Practice together: player badges and following a player", () => {
  test("a badge shows Ann with her initials, and her name in its tooltip", async ({ app }) => {
    await hostWithAnn(app);
    // No badge before Ann's cursor is known.
    await expect(annBadge(app)).toHaveCount(0);
    await annAt(app, "t0", 0, 1);
    await expect(annBadge(app)).toBeVisible();
    await expect(annBadge(app)).toHaveText("A");
    await expect(annBadge(app)).toHaveAttribute("aria-pressed", "false");
    await annBadge(app).hover();
    await expect(app.getByRole("tooltip")).toHaveText("Ann");
  });

  test("clicking Ann's badge shows her track and her cursor, and the view keeps up with her", async ({
    app,
  }) => {
    await followAnn(app);
    const cursor = app.getByTestId("remote-cursor");
    await expect(cursor).toHaveAttribute("data-player", "Ann");
    // Her note itself, whole (the cursor's wrapper has no size of its own).
    const note = cursor.getByTestId("remote-note");
    await expect(note).toBeInViewport({ ratio: 1 });
    // She moves to another track: the view goes with her.
    await annAt(app, "t0", 2);
    await expect(scoreRegion(app)).toHaveAccessibleName("Score: Guitar");
    await expect(note).toBeInViewport({ ratio: 1 });
    await expect(followingAnn(app)).toBeVisible();
    // Following sends no edit of the host's own: only where the host's cursor is.
    expect((await edits(app)).filter((e) => e.k === "ops")).toEqual([]);
  });

  test("Escape stops following", async ({ app }) => {
    await followAnn(app);
    await app.keyboard.press("Escape");
    await expect(followingAnn(app)).toHaveCount(0);
    await expect(annBadge(app)).toHaveAttribute("aria-pressed", "false");
    // Ann moves on; the view stays.
    await annAt(app, "t0", 0);
    await expect(app.getByTestId("remote-cursor")).toHaveCount(0);
    await expect(scoreRegion(app)).toHaveAccessibleName("Score: Bass");
  });

  test("a second click on the badge stops following, and Stop following does too", async ({
    app,
  }) => {
    await followAnn(app);
    await annBadge(app).click();
    await expect(followingAnn(app)).toHaveCount(0);
    await expect(annBadge(app)).toHaveAttribute("aria-pressed", "false");

    await annBadge(app).click();
    await expect(followingAnn(app)).toBeVisible();
    await app.getByRole("button", { name: "Stop following" }).click();
    await expect(followingAnn(app)).toHaveCount(0);
  });

  test("a scroll or a click of the host's own in the score stops following", async ({ app }) => {
    await followAnn(app);
    await scoreRegion(app).hover();
    await app.mouse.wheel(0, 200);
    await expect(followingAnn(app)).toHaveCount(0);

    await annBadge(app).click();
    await expect(followingAnn(app)).toBeVisible();
    await scoreRegion(app).click({ position: { x: 20, y: 20 } });
    await expect(followingAnn(app)).toHaveCount(0);
  });

  test("following stops when Ann leaves, and her badge goes", async ({ app }) => {
    await followAnn(app);
    await app.evaluate(() => window.__practiceTogether.frame({ type: "bye", reason: "left" }));
    await expect(followingAnn(app)).toHaveCount(0);
    await expect(annBadge(app)).toHaveCount(0);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`the badges and the Following chip have no WCAG violations in ${colorScheme} mode`, async ({
      app,
    }) => {
      await app.emulateMedia({ colorScheme });
      await followAnn(app);
      await expect(app.getByTestId("player-badges")).toBeVisible();
      await expect(app.getByTestId("follow-chip")).toBeVisible();
      await expectNoA11yViolations(app);
    });
  }
});
