import type { Locator, Page } from "@playwright/test";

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
 * Practice together: a view-only player asks the host for edit access (#274). The other player is
 * simulated by the page's Tauri mock (`window.__practiceTogether`), as in
 * practice-together-editing.spec.ts: it sends the frames the other app would send, and what this
 * app sent is read from `sentOf`.
 */

const GUEST = "ann0000000000000";
const CAPS = ["transport", "tab", "edit", "ask-edit"];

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

async function openDialog(app: Page) {
  await openSong(app);
  await emitMenuAction(app, "practice-together");
  const dialog = app.getByRole("dialog", { name: "Practice together" });
  await expect(dialog).toBeVisible();
  await waitForAnimations(app);
  return dialog;
}

type Edit = { k: string; [key: string]: unknown };

/** The `edit` messages this app sent, decoded. */
const edits = (app: Page): Promise<Edit[]> =>
  app.evaluate(
    () => window.__practiceTogether.sentOf("edit").map((m) => m.body) as unknown as Edit[],
  );

/** A frame from the other app: an edit message. */
const otherSays = (app: Page, body: Edit) =>
  app.evaluate((b) => window.__practiceTogether.frame({ type: "edit", body: b }), body);

const answers = async (app: Page) => (await edits(app)).filter((e) => e.k === "ask-answer");

const toast = (app: Page, text: string | RegExp) =>
  app.locator("[data-sonner-toast]").filter({ hasText: text });

const closeDialog = (app: Page) =>
  app.getByRole("button", { name: "Close", exact: true }).last().click();

/** Hosts a session and lets the simulated guest in, up to date and view-only (as players join). */
async function hostWithViewOnlyGuest(app: Page): Promise<{ dialog: Locator }> {
  const dialog = await openDialog(app);
  await dialog.getByRole("button", { name: "Start a session" }).click();
  await expect(dialog.getByTestId("room-code")).toBeVisible();
  const score = await fingerprint(app);
  await app.evaluate(
    ([s, guest, caps]) => {
      window.__practiceTogether.state("open");
      window.__practiceTogether.frame({
        type: "hello",
        name: "Ann",
        role: "guest",
        caps,
        score: s,
        guest,
      });
    },
    [score, GUEST, CAPS] as const,
  );
  const card = app.getByRole("alertdialog", { name: "Let this player in?" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Let in" }).click();
  await expect
    .poll(async () => (await edits(app)).find((e) => e.k === "rights"))
    .toMatchObject({ canEdit: false, hello: true });
  await otherSays(app, { k: "since", seq: -1, key: score.key });
  await expect.poll(async () => (await edits(app)).some((e) => e.k === "live")).toBe(true);
  await expect(dialog.getByRole("radio", { name: "Ann can view" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  return { dialog };
}

/** Joins a session as a view-only guest in this tab (the same tab as the host's: none is sent). */
async function joinAsViewOnlyGuest(app: Page, caps: readonly string[] = CAPS) {
  const dialog = await openDialog(app);
  await dialog.getByRole("radio", { name: "Join an existing session" }).click();
  await dialog.getByLabel("Room code").fill("ABCD-EFGH-JKMN-PQRS-TVWX");
  await dialog.getByRole("button", { name: "Join the session" }).click();
  await expect
    .poll(() => app.evaluate(() => window.__practiceTogether.sentOf("hello").length))
    .toBe(1);
  const score = await fingerprint(app);
  await app.evaluate(
    ([s, hostCaps]) => {
      window.__practiceTogether.frame({
        type: "hello",
        name: "Host",
        role: "host",
        caps: [...hostCaps],
        score: s,
      });
      window.__practiceTogether.frame({
        type: "welcome",
        session: "s1",
        version: 1,
        name: "Host",
        caps: [...hostCaps],
      });
    },
    [score, caps] as const,
  );
  await otherSays(app, { k: "rights", canEdit: false, hello: true });
  await expect.poll(async () => (await edits(app)).some((e) => e.k === "since")).toBe(true);
  await otherSays(app, { k: "live", seq: 0 });
  await expect(dialog.getByTestId("guest-edit-status")).toContainText("You can view the tab.");
  return dialog;
}

test.describe("Practice together: asking for edit access", () => {
  test("the host is asked with the dialog closed, and Allow lets the player edit", async ({
    app,
  }) => {
    await hostWithViewOnlyGuest(app);
    await closeDialog(app);

    await otherSays(app, { k: "ask" });
    const asked = toast(app, "Ann wants to edit");
    await expect(asked).toBeVisible();
    await asked.getByRole("button", { name: "Allow" }).click();

    await expect
      .poll(async () => (await edits(app)).filter((e) => e.k === "rights").at(-1))
      .toMatchObject({ canEdit: true });
    await expect.poll(() => answers(app)).toEqual([{ k: "ask-answer", ok: true }]);
    // The rights go out before the answer, so the player can edit when it hears yes.
    const sent = await edits(app);
    expect(sent.findLastIndex((e) => e.k === "rights")).toBeLessThan(
      sent.findIndex((e) => e.k === "ask-answer"),
    );
    await expect(asked).toHaveCount(0);

    await emitMenuAction(app, "practice-together");
    const dialog = app.getByRole("dialog", { name: "Practice together" });
    await expect(dialog.getByRole("radio", { name: "Ann can edit" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(dialog.getByTestId("edit-request")).toHaveCount(0);
  });

  test("Deny says no, and a second ask within the minute is refused at once", async ({ app }) => {
    const { dialog } = await hostWithViewOnlyGuest(app);
    await otherSays(app, { k: "ask" });
    const row = dialog.getByTestId("edit-request");
    await expect(row).toContainText("Wants to edit");
    await expect(toast(app, "Ann wants to edit")).toBeVisible();
    await dialog.getByRole("button", { name: "Deny Ann" }).click();

    await expect
      .poll(() => answers(app))
      .toEqual([{ k: "ask-answer", ok: false, retryMs: 60_000 }]);
    await expect(row).toHaveCount(0);
    // Answered from the dialog: the toast goes too.
    await expect(toast(app, "Ann wants to edit")).toHaveCount(0);

    await otherSays(app, { k: "ask" });
    await expect.poll(async () => (await answers(app)).length).toBe(2);
    const again = (await answers(app))[1]!;
    expect(again).toMatchObject({ k: "ask-answer", ok: false });
    expect(again.retryMs).toBeGreaterThan(0);
    expect(again.retryMs).toBeLessThanOrEqual(60_000);
    // No new request for the host.
    await expect(dialog.getByTestId("edit-request")).toHaveCount(0);
    await expect(toast(app, "Ann wants to edit")).toHaveCount(0);
    expect((await edits(app)).filter((e) => e.k === "rights" && e.canEdit === true)).toHaveLength(
      0,
    );
  });

  test("a view-only guest asks from the read-only message and can edit once the host says yes", async ({
    app,
  }) => {
    test.slow();
    await joinAsViewOnlyGuest(app);
    await closeDialog(app);

    // Trying to edit says the tab is view-only, with a button to ask.
    await emitMenuAction(app, "toggle-edit-mode");
    const readOnly = toast(app, "You can view this tab.");
    await expect(readOnly).toBeVisible();
    await readOnly.getByRole("button", { name: "Request edit access" }).click();
    await expect
      .poll(async () => (await edits(app)).filter((e) => e.k === "ask"))
      .toEqual([{ k: "ask" }]);
    await expect(toast(app, "Request sent")).toBeVisible();
    // While it waits, the message has no button.
    await emitMenuAction(app, "toggle-edit-mode");
    await expect(toast(app, "You asked the host for edit access")).toBeVisible();
    await expect(app.getByRole("button", { name: "Request edit access" })).toHaveCount(0);

    // The host says yes.
    await otherSays(app, { k: "rights", canEdit: true });
    await otherSays(app, { k: "ask-answer", ok: true });
    await expect(toast(app, "You can edit now")).toBeVisible();
    await emitMenuAction(app, "toggle-edit-mode");
    await expect(scoreRegion(app)).toBeFocused();
    await app.keyboard.press("Delete");
    await expect
      .poll(async () => (await edits(app)).some((e) => e.k === "ops"), { timeout: 10_000 })
      .toBe(true);
  });

  test("a guest told no is told when it may ask again", async ({ app }) => {
    await joinAsViewOnlyGuest(app);
    await closeDialog(app);
    await emitMenuAction(app, "toggle-edit-mode");
    await toast(app, "You can view this tab.")
      .getByRole("button", { name: "Request edit access" })
      .click();
    await otherSays(app, { k: "ask-answer", ok: false, retryMs: 60_000 });
    await expect(toast(app, "The host said no. You can ask again in a minute.")).toBeVisible();
    // Within the minute there is no button to ask again.
    await emitMenuAction(app, "toggle-edit-mode");
    await expect(toast(app, "You can view this tab.")).toBeVisible();
    await expect(app.getByRole("button", { name: "Request edit access" })).toHaveCount(0);
  });

  test("with a host on an older version there is no button to ask", async ({ app }) => {
    await joinAsViewOnlyGuest(app, ["transport", "tab", "edit"]);
    await closeDialog(app);
    await emitMenuAction(app, "toggle-edit-mode");
    await expect(toast(app, "You can view this tab.")).toBeVisible();
    await expect(app.getByRole("button", { name: "Request edit access" })).toHaveCount(0);
    expect((await edits(app)).filter((e) => e.k === "ask")).toHaveLength(0);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`the session dialog with a request for edit access has no WCAG violations in ${colorScheme} mode`, async ({
      app,
    }) => {
      await app.emulateMedia({ colorScheme });
      const { dialog } = await hostWithViewOnlyGuest(app);
      await otherSays(app, { k: "ask" });
      await expect(dialog.getByRole("button", { name: "Allow Ann to edit" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Deny Ann" })).toBeVisible();
      await expectNoA11yViolations(app, { popup: "[role=dialog]" });
    });
  }
});
