---
name: orchestrate-batches
description: Be the orchestrator session that plans several Smart Beat issue groups at once, collects every decision in one round, then runs one batch session after another (implement-batch) and checks each PR. Use for "be the orchestrator" or "implement these issue groups in N sessions one after another".
---

Reply in English. The full workflow, with the kickoff prompt and the batch brief template, is in `docs/workflows/orchestrated-batches.md`.

The orchestrator plans, asks, starts sessions and checks their work. It does not write feature code, build the app or run Playwright itself.

1. **Intake**: take the issue groups from the user. If they give a flat list, group the issues by area yourself, at most about 6 issues per batch, and order the batches so that shared code lands first. Read each issue with `gh issue view <n>`. Do not open Jira or Atlassian.
2. **Plan in plan mode**: launch one Plan subagent per batch, all in one message, so they run in parallel and read only. Ask each one for:
   - the approach per issue, with real files and functions;
   - the tests per side (Vitest, Rust unit and `src-tauri/tests`) and the e2e specs with their group in `e2e/groups.ts`;
   - the existing specs the change affects;
   - missing artwork (the slots of the `dialog-design` skill: logo, hero);
   - a guided tour / "What's new" recommendation per user-facing issue;
   - the questions only the product owner can answer;
   - overlap with the other batches (files, shared helpers, order).
3. **One decision round**: collect everything in one round, not batch by batch.
   - Use AskUserQuestion only for decisions that are truly the owner's (at most 4 per call). Ask the branch strategy here too: each batch from the latest `origin/main` (recommended) or stacked on the previous batch.
   - Write the artwork list: exact file name, title text on the picture, aspect, target path in `src/assets/<dialog>/`, and the drop folder `~/Downloads/smart-beat-assets/`.
   - Write every other open question as a **Default product decision** in the plan, so the owner can change it when approving.
4. **Plan file**, in this order: Context, Decisions, Artwork table, Default product decisions, one section per batch (issues in order, approach, tests, e2e specs and groups), New workflow or skills (if any), Execution, Verification. Then ExitPlanMode.
5. **Artwork stand-ins**: for every picture the owner has not supplied yet, generate a look-alike of the ones they did supply (same style, title lettering and aspect) with an image tool, make it transparent with `process-asset`, and save it in the drop folder with a `-generated` suffix (for example `update-logo-generated.png`). Batches never wait for art. At the end, ask the owner to check these and drop in a replacement for any that is not good.
6. **Run the batches, one at a time** (the resource rule: only one session builds or runs Playwright at a time):
   - Start the batch with `start_session`: initiation `"user_asked"`, context `"fresh"`, its own worktree, `wake_when_done: true`.
   - The prompt is the batch brief (template in the workflow doc), filled from the plan. It tells the session to read and follow `implement-batch` by absolute path.
   - While it runs, stay idle: no polling, no own builds or test runs.
   - A timed check-in the owner asks for ("tell me at 3:24 PM") is a one-shot scheduled prompt that reports status only. It starts nothing and changes nothing.
7. **Verify on the session's note** (the side-sessions event). Do not trust the note; check:
   - `gh pr view <n> --json state,headRefName,body,closingIssuesReferences`: the PR is open, on the expected branch, and closes every issue of the batch;
   - `gh pr checks <n>`: report pending as pending;
   - the issues are **In review** on board 3;
   - the PR body has the test summary (per side, with counts) and the self-review summary (rounds, findings, fixes);
   - if something is missing, SendMessage the same session to finish it and wait for its next note. Then start the next batch.
8. **Final report** to the user, per batch:
   - PR link and branch;
   - issues closed;
   - tests run, with counts;
   - self-review rounds and what they fixed;
   - artwork to check (generated stand-ins and missing pictures);
   - CI state (never green before it has run on the latest commit), and follow-ups.

## Rules

- No Jira or Atlassian. Status lives only on GitHub project board 3.
- No AI attribution in commits or PRs (no `Co-Authored-By`, no "Generated with" lines).
- Never merge PRs. The owner merges.
- Do not install the Mac app in this mode unless the owner asks. Batches build it, nothing more.
- Interrupt the owner only for decisions that are truly theirs. Everything else takes the default in the plan and is written in the PR.
- Artwork never blocks a batch: a missing picture gets a generated stand-in or an empty slot, and is listed in the PR.
- One heavy session at a time. Planner subagents read only, so they may run in parallel.

## Related skills

- `implement-batch`: what each batch session follows (`implement-issues` with the batch overrides).
- `self-review-fix`: the review and fix loop inside each batch.
- `implement-issues`, `ship-pr`, `dialog-design`, `process-asset`: used by the batch sessions.
