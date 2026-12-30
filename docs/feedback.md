# Bug reports and feedback from the app

**Help › Report a Bug** (also an action on some error messages, "Report this problem") files what the user types as an issue in [`mbalyi/smart-beat`](https://github.com/mbalyi/smart-beat/issues), with no GitHub account needed. It is its own, user-started send: it does not depend on the usage counters or the crash report switches, and it does not use Sentry's user feedback.

## What is sent

Nothing until the user presses **Send**, and only what the review step shows:

- the kind (bug, idea or other), the title, what happened, the optional steps to reproduce,
- an optional contact e-mail,
- the diagnostics the user left ticked: app version, operating system, processor, Tauri version, installer type, audio engine, the last failed actions (`<area>:<kind> (<command>)`, never their messages) and, when [crash reports](crash-reports.md) sent one of them, its report id.

**The report is public.** The dialog says so before the user types, and links the private address for security problems. No song, file name or folder is attached. A title filled in by "Report this problem" is the title of the error message, never its details.

## Where it goes

The app's Rust core (`src-tauri/src/feedback.rs`) posts the report as JSON to the Worker in [`feedback/`](../feedback) (`POST /v1/report`). The Worker checks it strictly, turns it into an issue and files it as a GitHub App that may only write issues of this repository:

- labels `user-report` plus `bug` or `enhancement`,
- the user's text inside code blocks, so it cannot mention anyone, link anywhere or add Markdown or HTML; the title has its mentions and links broken,
- the diagnostics as a folded table.

The Worker stores and logs nothing of a report. To limit abuse it takes 3 reports per address in ten minutes and 50 in total per day; for that it keeps a hash of the address for ten minutes. It is separate from the [usage counters](analytics.md), which take no free text.

When the Worker cannot be reached, or the build has no address for it (local and pull request builds), the dialog offers to open the same text as a prefilled GitHub issue in the browser; that needs a GitHub account.

## Setting it up (maintainer, once)

1. **Create a GitHub App** (Settings › Developer settings › GitHub Apps): no webhook, repository permission **Issues: Read and write** and nothing else. Install it on `mbalyi/smart-beat` only. Note its **App ID** and the **installation id** (the number at the end of the installation's address).
2. **Generate a private key** for the app and convert it to the format the Worker reads:

   ```bash
   openssl pkcs8 -topk8 -nocrypt -in downloaded-key.pem -out key.pkcs8.pem
   ```

3. **Create the label** `user-report` in the repository.
4. **Deploy the Worker** and give it the secrets, in `feedback/`:

   ```bash
   pnpm install && pnpm run deploy
   pnpm exec wrangler secret put GITHUB_APP_ID
   pnpm exec wrangler secret put GITHUB_APP_INSTALLATION_ID
   pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY < key.pkcs8.pem
   ```

   Then delete both key files. For deploys from `main`, add the repository secret `CLOUDFLARE_API_TOKEN_FEEDBACK` ([`feedback-deploy.yml`](../.github/workflows/feedback-deploy.yml)).

5. **Tell release builds where it is:** set the repository variable `FEEDBACK_URL` to `https://smart-beat-feedback.<account>.workers.dev/v1/report`.
6. **Board:** check that project 3's auto-add workflow takes issues of this repository, so reports appear on the board.

For a local build, set `SMART_BEAT_FEEDBACK_URL` in the environment before building.

## Testing

`pnpm --dir feedback test` covers validation, the limits and how typed text is made harmless; `cargo test` covers sending against a local stand-in; `pnpm test` and `e2e/report-bug.spec.ts` cover the dialog.
