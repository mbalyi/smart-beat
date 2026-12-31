# Bug reports and feedback from the app

**Help › Report a Bug** (also an action on some error messages, "Report this problem") files what the user types as an issue in [`mbalyi/smart-beat`](https://github.com/mbalyi/smart-beat/issues). No GitHub account is needed when the app can send the report itself; when it cannot, the browser way [below](#where-it-goes) needs one. It is its own, user-started send: it does not depend on the usage counters or the crash report switches, and it does not use Sentry's user feedback.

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

The Worker stores and logs nothing of a report. It takes JSON only, and nothing a web page sends (an `Origin` header). To limit abuse it takes 3 reports per address (per /64 for IPv6) in ten minutes and 50 in total per day; for that it keeps a hash of the address for at most twenty minutes. It is separate from the [usage counters](analytics.md), which take no free text.

When the Worker cannot be reached, has taken too many reports (the limits above), or the build has no address for it (local and pull request builds), the dialog offers to open the same text as a prefilled GitHub issue in the browser; that needs a GitHub account.

## Setting it up (maintainer, once)

1. **Create a GitHub App** (Settings › Developer settings › GitHub Apps): any homepage address (the repository will do), **Webhook › Active** unticked, repository permission **Issues: Read and write** and nothing else (GitHub adds Metadata: read by itself), **Only on this account**. Install it on `mbalyi/smart-beat` only. Note its **App ID** and the **installation id** (the number at the end of the installation's address).
2. **Generate a private key** for the app and convert it to the format the Worker reads:

   ```bash
   openssl pkcs8 -topk8 -nocrypt -in ~/Downloads/<app-name>.<date>.private-key.pem -out ~/Downloads/key.pkcs8.pem
   ```

3. **Create the label** in the repository:

   ```bash
   gh label create user-report -R mbalyi/smart-beat --color d4c5f9 --description "Sent from the app"
   ```

4. **Deploy the Worker** and give it the secrets, in `feedback/`:

   ```bash
   pnpm install && pnpm exec wrangler login && pnpm run deploy
   pnpm exec wrangler secret put GITHUB_APP_ID
   pnpm exec wrangler secret put GITHUB_APP_INSTALLATION_ID
   pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY < ~/Downloads/key.pkcs8.pem
   pnpm exec wrangler secret list
   ```

   Then delete both key files. With several Cloudflare accounts, set `CLOUDFLARE_ACCOUNT_ID` first: a piped `secret put` cannot ask which one. For deploys from `main` ([`feedback-deploy.yml`](../.github/workflows/feedback-deploy.yml)), add the repository secret `CLOUDFLARE_API_TOKEN_FEEDBACK` (a Cloudflare token with **Workers Scripts: Edit**); the secret `CLOUDFLARE_ACCOUNT_ID` is the one the other Workers use.

5. **Tell release builds where it is:** set the repository variable `FEEDBACK_URL` to the Worker's address with `/v1/report` and no slash after it, such as `https://smart-beat-feedback.<account>.workers.dev/v1/report`. Only builds made afterwards have it.
6. **Board:** check that project 3's auto-add workflow takes issues of this repository, so reports appear on the board.

### Check that it works

```bash
curl -i -X POST https://smart-beat-feedback.<account>.workers.dev/v1/report -H "content-type: application/json" -d "{}"
```

This answers **400** `{"error":"invalid"}` and files nothing, so it does not test the GitHub secrets. For that, build with `SMART_BEAT_FEEDBACK_URL` set (for a local build the variable comes from the environment, not from `.env`), send one report, check its labels and that it is on the board, then close the issue: it is public. `pnpm exec wrangler tail` in `feedback/` shows why GitHub refused: 401, the App ID and the key do not match; 404, wrong installation id; 403 or 422, the app's permission or its installation. Failed attempts count toward the limits too.

## Testing

`pnpm --dir feedback test` covers validation, the limits and how typed text is made harmless; `cargo test` covers sending against a local stand-in; `pnpm test` and `e2e/report-bug.spec.ts` cover the dialog.
