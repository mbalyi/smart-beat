---
name: implement-batch
description: Autonomous batch session started by the orchestrator. Implement a pre-approved batch of Smart Beat issues end to end with no questions, affected-only e2e, a build without install, self-review and one PR.
---

Reply in English.

This is `implement-issues` with these overrides; everything not overridden follows `implement-issues`. The session is started by `orchestrate-batches` with a **brief**: the batch's section of the approved plan, the owner's decisions and the artwork rows. The skills named here (`implement-issues`, `ship-pr`, `process-asset`, `dialog-design`, `self-review-fix`, `orchestrate-batches`) are in the same `.agents/skills/` folder: read them from the same folder as this file, even when this session runs in another worktree.

1. **Sync**: `git fetch`, then create `feat/<batch-slug>` from the latest `origin/main` inside the session's own worktree (`git switch -c feat/<batch-slug> origin/main`), even if the worktree started on another branch. A PR merged in the meantime is included; if a later batch conflicts, this batch resolves it.
2. **No questions**: the brief is the approved plan. Skip the plan approval and never use AskUserQuestion (the tour question is already answered in the brief). For anything unclear, take the brief's default decision, or else the smallest choice consistent with the issue, and write it in the PR under **Decisions taken**. Stop and ask only for something destructive or impossible (for example a missing permission); then finish everything else first and name the blocked step in the final message.
3. **Board**: move every batch issue to **In progress** on project 3 (commands in `implement-issues`). If the project permissions are missing, go on and report the step as pending.
4. **Implement** issue by issue in the brief's order, and commit after each issue (`feat: <what> (#n)`, `fix: ... (#n)`; no trailers). Tests on both sides as `implement-issues` says: Vitest and Playwright for the UI, unit tests and `src-tauri/tests` for Rust, a regression test for every bug. Add the tour and What's new entries exactly as the brief decided (`src/lib/tour/feature-registry.ts`, `since` from the brief). New or reworked dialogs follow `dialog-design`.
5. **Artwork**: look in `~/Downloads/smart-beat-assets/` for the brief's file names. Prefer the owner's file (`update-logo.png`) over a `-generated` stand-in (`update-logo-generated.png`). Process it with `process-asset` into `src/assets/<dialog>/` (transparent `.webp`, alpha check). If nothing is there, build the slot with the brief's fallback art (an existing logo or hero); never wait for a picture. Check the folder again just before shipping and swap in any file that arrived. List in the PR under **Artwork to check** every picture that is a generated stand-in or a fallback, and where it is used.
6. **Verify, affected only** (not the 30-job queue):
   - `source ~/.cargo/env && pnpm check`; `pnpm licenses:check` when dependencies changed.
   - Pick the e2e specs:
     - new and changed specs (`git diff --name-only origin/main -- e2e/`);
     - existing specs that cover the touched modules: take the touched files from `git diff --name-only origin/main`, then `grep -l` in `e2e/` for their component names, `data-testid`s, `data-tour` targets and visible labels;
     - every spec the brief lists.
   - Run them on both browsers with retries off, so a flaky test shows:
     `pnpm exec playwright test <specs> --project=chromium --project=webkit --retries=0`.
     New dialogs need axe scans in light and dark in their spec.
   - A new spec goes into exactly one group in `e2e/groups.ts` (a feature group or one smoke theme); `pnpm test` checks it.
   - Fix every failure and flake. A bug found while testing gets a regression test that fails without the fix. Re-run what failed, then the whole affected set once more at the end.
   - Long runs go in the Terminal panel (`run_in_terminal`) or as background commands; wait for their end with a `Monitor`, not a tight polling loop.
7. **Build without installing**: `source ~/.cargo/env && pnpm tauri build` in the background must succeed. Do not run `install-mac-app` and do not copy anything into `/Applications`: only one session at a time uses the machine, and the owner installs after the batches.
8. **Self-review**: follow `self-review-fix` until a round is clean (at most 3 rounds).
9. **Ship**: follow `ship-pr`: one PR that closes every batch issue (`Closes #n` each), no AI attribution, board to **In review**. PR body sections:
   - **Summary**
   - **Per issue**: what changed, the main files, `Closes #n`
   - **Decisions taken**: every default you chose in step 2
   - **Tests run**: the commands, with the pass counts per browser (Chromium, WebKit), Vitest and cargo counts
   - **Self-review**: rounds, findings, fixes with commit hashes, follow-ups
   - **Artwork to check**: generated stand-ins and fallbacks, with paths
   - **Not run locally**: the full e2e queue, left to CI
10. **Final message** to the orchestrator, short:
    - PR link and branch;
    - per issue: done, partial or blocked;
    - test counts (Vitest, cargo, Playwright per browser) and the build result;
    - the self-review summary (rounds, fixed, open);
    - the artwork to check: ask the owner to look at the generated pictures and to upload a new one with the same name if one is not right;
    - anything pending (board step, permissions, CI not yet run).

Never claim CI is green before it has run on the latest commit. Never merge the PR.
