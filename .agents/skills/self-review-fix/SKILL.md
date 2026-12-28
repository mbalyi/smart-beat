---
name: self-review-fix
description: Review your own Smart Beat branch before opening or updating a PR and fix every finding automatically, in rounds until one is clean.
---

Reply in English.

Use it before `ship-pr` opens or updates a PR (the `implement-batch` session runs it in step 8). The skills named here (`review-pr`, `dialog-design`, `ship-pr`) are in the same `.agents/skills/` folder: read them from the same folder as this file.

1. **Scope**: commit or stage the work first, then `git fetch` and read `git diff origin/main...HEAD` (and `git diff --stat` for the file list). Keep the brief or the issues (`gh issue view <n>`) next to it: the review checks the diff against what was asked.
2. **Review round**:
   - Run the built-in `code-review` skill at `high` on the branch diff, with `--fix` if it is available so it applies the fixes; otherwise apply them yourself.
   - Then go through the `review-pr` checklist yourself:
     - correctness and regressions, including the paths the diff does not touch but calls;
     - a regression test for each bug fix, which fails without the fix;
     - tests on both sides when Rust and UI both changed;
     - accessibility of new UI: accessible names, keyboard order, Escape, axe scans in light and dark;
     - `dialog-design` for every new or reworked dialog;
     - README, CHANGELOG, What's new (`src/lib/tour/feature-registry.ts`) and docs for user-facing changes;
     - every new e2e spec in exactly one group in `e2e/groups.ts`;
     - `AGENTS.md` rules: no user song files, no AI attribution, licences of new dependencies;
     - leftover debug code: `console.log`, `dbg!`, `test.only`, commented-out code, temporary files.
3. **Triage** each finding:
   - **Confirmed**: fix it (a bug gets a regression test).
   - **False positive**: note why in one line.
   - **Out of scope or pre-existing**: list it as a follow-up; do not fix it in this PR unless it is a one-liner.
   - Commit the fixes (`fix: <what> (self-review)`, no trailers).
4. **Re-run only what the fixes touch**: the affected Vitest files (`pnpm exec vitest run <files>`), the cargo tests (`source ~/.cargo/env && cargo test --manifest-path src-tauri/Cargo.toml <name>`), and the affected Playwright specs on both browsers (`pnpm exec playwright test <specs> --project=chromium --project=webkit --retries=0`). Run `source ~/.cargo/env && pnpm check` once at the end of the loop.
5. **Repeat** from step 2 until a round finds nothing new, at most 3 rounds. If findings remain after 3 rounds, list them in the PR as open.
6. **Record** in the PR body under **Self-review**:
   - the number of rounds;
   - the findings, one line each, with their triage;
   - the fixes with commit hashes;
   - the follow-ups and anything left open.

Never approve your own PR (GitHub forbids it), and never post the review as a PR comment unless asked.
