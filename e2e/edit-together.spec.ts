import type { Page } from "@playwright/test";

import {
  PRACTICE_SONG,
  emitMenuAction,
  expect,
  expectNoA11yViolations,
  openSong,
  test,
  waitForAnimations,
} from "./fixtures";

/**
 * Edit together (#281): a co-writing session. The other player is simulated by the page's Tauri
 * mock (`window.__practiceTogether`), as in practice-together.spec.ts: it sends the frames a guest
 * would send (and answers pings and commands), and what the host sent is read from `sentOf`.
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

const dialogOf = (app: Page) => app.getByRole("dialog", { name: "Edit together" });
const chip = (app: Page) => app.getByTestId("together-chip");
const group = (app: Page) => app.getByRole("group", { name: "Play together" });
const sent = (app: Page, type: string) =>
  app.evaluate((t) => window.__practiceTogether.sentOf(t), type);

async function openFromMenu(app: Page) {
  await openSong(app);
  await emitMenuAction(app, "edit-together");
  const dialog = dialogOf(app);
  await expect(dialog).toBeVisible();
  await waitForAnimations(app);
  return dialog;
}

/** A guest says hello: an app that knows Edit together, unless `caps` says otherwise. */
async function guestHello(
  app: Page,
  caps = ["transport", "tab", "edit", "lanes", "halt", "cowrite"],
) {
  const score = await fingerprint(app);
  await app.evaluate(
    ([s, guest, c]) => {
      window.__practiceTogether.state("open");
      window.__practiceTogether.frame({
        type: "hello",
        name: "Ann",
        role: "guest",
        caps: c,
        score: s,
        guest,
        mode: "cowrite",
      });
    },
    [score, GUEST, caps] as const,
  );
  return score;
}

/** Hosts an Edit together session and lets the simulated guest in; resolves once in sync. */
async function hostWithGuest(app: Page) {
  const dialog = await openFromMenu(app);
  await dialog.getByRole("button", { name: "Start a session" }).click();
  await expect(dialog.getByTestId("room-code")).toBeVisible();
  const score = await guestHello(app);
  const card = app.getByRole("alertdialog", { name: "Let this player in?" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Let in" }).click();
  await expect(chip(app)).toHaveAttribute("data-phase", "synchronized", { timeout: 15_000 });
  return { dialog, score };
}

const closeDialog = (app: Page) =>
  app.getByRole("button", { name: "Close", exact: true }).last().click();

test.describe("Edit together", () => {
  test("opens from the toolbar button and from Playback › Edit Together", async ({ app }) => {
    await openSong(app);
    await app.getByTestId("edit-together-button").click();
    const dialog = dialogOf(app);
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("data-mode", "cowrite");
    await expect(dialog.getByTestId("mode-hint")).toContainText("Everyone can edit it");
    await closeDialog(app);
    await expect(dialog).toBeHidden();

    await emitMenuAction(app, "edit-together");
    await expect(dialogOf(app)).toBeVisible();
    // The Practice together dialog is still its own.
    await closeDialog(app);
    await emitMenuAction(app, "practice-together");
    await expect(app.getByRole("dialog", { name: "Practice together" })).toBeVisible();
  });

  test("hosts a session: the guest is welcomed to Edit together and can edit by default", async ({
    app,
  }) => {
    const { dialog } = await hostWithGuest(app);
    await expect
      .poll(async () => (await sent(app, "welcome"))[0])
      .toMatchObject({ type: "welcome", mode: "cowrite" });
    await expect.poll(async () => (await sent(app, "welcome"))[0]?.caps).toContain("cowrite");
    // Players join able to edit: the first rights message says so.
    await expect
      .poll(async () =>
        (await sent(app, "edit")).map((m) => m.body as { k: string }).find((b) => b.k === "rights"),
      )
      .toMatchObject({ canEdit: true, hello: true });
    await expect(dialog.getByTestId("transport-hint")).toContainText(
      "Play in the toolbar plays only on your computer",
    );
    // The open dialog is modal and hides the toolbar from assistive technology, so the chip's
    // name is read once it is closed (as in practice-together.spec.ts).
    await closeDialog(app);
    await expect(dialog).toBeHidden();
    await expect(chip(app)).toHaveAccessibleName(/^Edit together: synchronized with Ann/);
  });

  test("turns away an app that does not know Edit together", async ({ app }) => {
    const dialog = await openFromMenu(app);
    await dialog.getByRole("button", { name: "Start a session" }).click();
    await expect(dialog.getByTestId("room-code")).toBeVisible();
    await guestHello(app, ["transport", "tab", "edit", "lanes", "halt"]);
    await expect.poll(() => sent(app, "refuse")).toEqual([{ type: "refuse", reason: "version" }]);
    await expect(app.getByRole("alertdialog", { name: "Let this player in?" })).toHaveCount(0);
  });

  test("the toolbar's Play stays on this computer; Play together starts everyone", async ({
    app,
  }) => {
    await hostWithGuest(app);
    await closeDialog(app);

    // Solo: it plays here and no start goes to the guest.
    await app.getByRole("button", { name: "Play", exact: true }).click();
    await expect(app.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    await expect(group(app).getByRole("status")).toHaveText("Playing solo");
    await app.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(app.getByRole("button", { name: "Play", exact: true })).toBeVisible();
    expect(await sent(app, "cmd")).toEqual([]);

    // Together: a shared start goes out, and it plays here as the group's.
    await group(app).getByRole("button", { name: "Play together" }).click();
    await expect.poll(async () => (await sent(app, "cmd")).length).toBe(1);
    const [start] = await sent(app, "cmd");
    expect(start!.cmd).toMatchObject({ action: "play", speed: 100 });
    await expect(group(app).getByRole("status")).toHaveText("Playing together", {
      timeout: 10_000,
    });
    // The solo Play waits while it runs, and says why.
    await expect(app.getByRole("button", { name: "Pause", exact: true })).toBeDisabled();
    await app.getByRole("button", { name: "Pause", exact: true }).locator("..").hover();
    await expect(app.getByRole("tooltip")).toHaveText("Group playback is running");

    // Pause together pauses everyone.
    await group(app).getByRole("button", { name: "Pause together" }).click();
    await expect
      .poll(async () => (await sent(app, "cmd")).map((m) => (m.cmd as { action: string }).action))
      .toEqual(["play", "pause"]);
    await expect(app.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`the Edit together dialog has no WCAG violations in ${colorScheme} mode`, async ({
      app,
    }) => {
      test.slow();
      await app.emulateMedia({ colorScheme });
      const dialog = await openFromMenu(app);
      // 1. Choose
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });
      await dialog.getByRole("radio", { name: "Join an existing session" }).click();
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });
      await dialog.getByRole("radio", { name: "Start a new session" }).click();
      // 2. Connect, 3. In the session
      await dialog.getByRole("button", { name: "Start a session" }).click();
      await expect(dialog.getByTestId("room-code")).toBeVisible();
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });
      await guestHello(app);
      await app.getByRole("alertdialog").getByRole("button", { name: "Let in" }).click();
      await expect(dialog.getByTestId("peer-other")).toContainText("Ann", { timeout: 15_000 });
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });
      // The toolbar with the Play together group, on the whole page.
      await closeDialog(app);
      await expect(group(app)).toBeVisible();
      await waitForAnimations(app);
      await expectNoA11yViolations(app);
    });
  }
});
