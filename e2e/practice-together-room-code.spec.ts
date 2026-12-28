import type { Page } from "@playwright/test";

import { emitMenuAction, expect, openSong, test, waitForAnimations } from "./fixtures";

/**
 * Practice together: a room code typed without hyphens, pasted with spaces or chat-app dashes, or
 * meant for the other connection type (#270). Joining goes through the mock in e2e/tauri-mock.js
 * (`practice_join`, `practice_signal_join`); `window.__practiceSignal` turns the internet on.
 */

declare global {
  interface Window {
    __practiceSignal?: { available: boolean };
  }
}

/** Reloads the app with the internet option in the build, as a release with a signaling Worker. */
async function withInternet(app: Page) {
  await app.addInitScript(() => {
    window.__practiceSignal = { available: true };
  });
  await app.reload();
  await expect(app.getByRole("heading", { level: 1 })).toBeVisible();
}

async function openJoin(app: Page) {
  await openSong(app);
  await emitMenuAction(app, "practice-together");
  const dialog = app.getByRole("dialog", { name: "Practice together" });
  await expect(dialog).toBeVisible();
  await waitForAnimations(app);
  await dialog.getByRole("radio", { name: "Join an existing session" }).click();
  return dialog;
}

const callsOf = (app: Page, cmd: string) =>
  app.evaluate(
    (c) => window.__ipcCalls.filter((call) => call.cmd === c).map((call) => call.args),
    cmd,
  );

/** The internet option needs WebRTC in the page; a browser without it never offers it. */
async function skipWithoutRtc(app: Page) {
  const rtc = await app.evaluate(() => typeof RTCPeerConnection !== "undefined");
  test.skip(!rtc, "This browser has no WebRTC, so the app does not offer the internet.");
}

test.describe("Practice together: the room code (#270)", () => {
  test("joins over the internet with a code typed without hyphens", async ({ app }) => {
    await skipWithoutRtc(app);
    await withInternet(app);
    const dialog = await openJoin(app);
    await dialog.getByRole("radio", { name: "Over the internet" }).click();
    const field = dialog.getByLabel("Room code");
    await field.pressSequentially("abcdefgh");
    await expect(field).toHaveValue("ABCD-EFGH");
    await dialog.getByRole("button", { name: "Join the session" }).click();
    await expect
      .poll(() => callsOf(app, "practice_signal_join"))
      .toEqual([expect.objectContaining({ code: "ABCD-EFGH" })]);
  });

  test("an internet code typed on the same network offers the switch, and joins after it", async ({
    app,
  }) => {
    await skipWithoutRtc(app);
    await withInternet(app);
    const dialog = await openJoin(app);
    await expect(dialog.getByRole("radio", { name: "Same network" })).toBeChecked();
    const field = dialog.getByLabel("Room code");
    await field.pressSequentially("abcd efgh");
    await expect(field).toHaveValue("ABCD-EFGH");
    const join = dialog.getByRole("button", { name: "Join the session" });
    await join.click();

    await expect(dialog.getByRole("alert")).toContainText(
      "This looks like an Over the internet code",
    );
    await expect(field).toHaveAccessibleDescription(/This looks like an Over the internet code/);
    expect(await callsOf(app, "practice_join")).toEqual([]);
    // Nothing switches on its own.
    await expect(dialog.getByRole("radio", { name: "Same network" })).toBeChecked();

    await dialog.getByRole("button", { name: "Switch to Over the internet" }).click();
    await expect(dialog.getByRole("radio", { name: "Over the internet" })).toBeChecked();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await join.click();
    await expect
      .poll(() => callsOf(app, "practice_signal_join"))
      .toEqual([expect.objectContaining({ code: "ABCD-EFGH" })]);
  });

  test("a pasted code is grouped and sent grouped, and a short one is refused", async ({ app }) => {
    const dialog = await openJoin(app);
    const field = dialog.getByLabel("Room code");
    const join = dialog.getByRole("button", { name: "Join the session" });

    // Too short for the same network: said next to the field, and nothing is sent.
    await field.click();
    await app.keyboard.insertText("abcd efgh jk");
    await expect(field).toHaveValue("ABCD-EFGH-JK");
    await join.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Same network codes have 20 letters and digits; this one has 10.",
    );
    expect(await callsOf(app, "practice_join")).toEqual([]);

    // A whole code as a chat app shows it: lower case, spaces and en dashes.
    await field.fill("");
    await field.click();
    await app.keyboard.insertText("abcd\u2013efgh\u2013jkmn pqrs\u2014tvwx");
    await expect(field).toHaveValue("ABCD-EFGH-JKMN-PQRS-TVWX");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await join.click();
    await expect
      .poll(() => callsOf(app, "practice_join"))
      .toEqual([{ code: "ABCD-EFGH-JKMN-PQRS-TVWX" }]);
  });

  test("Backspace right after a hyphen deletes the character before it", async ({ app }) => {
    const dialog = await openJoin(app);
    const field = dialog.getByLabel("Room code");
    await field.pressSequentially("abcdefgh");
    await expect(field).toHaveValue("ABCD-EFGH");
    await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(5, 5));
    await field.press("Backspace");
    await expect(field).toHaveValue("ABCE-FGH");
  });
});
