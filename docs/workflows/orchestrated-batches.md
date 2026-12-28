# Orchestrated batches

## Purpose

Deliver many GitHub issues with as few owner interruptions as possible. One orchestrator session plans every batch up front, collects all decisions and artwork requests in a single round, and then runs one implementation session per batch, one after another. Each batch ships one PR that closes its issues.

Skills: `orchestrate-batches` (the orchestrator), `implement-batch` (each batch session) and `self-review-fix` (the review loop inside a batch).

## Roles

- **Orchestrator session**: groups the issues, plans, asks the owner once, starts the batch sessions and checks their PRs. It writes no feature code and never builds or runs Playwright.
- **Planner subagents**: one Plan subagent per batch, started together in one message. They read code and issues only and return the approach, tests, affected specs, missing artwork, tour advice, owner questions and overlap with other batches.
- **Batch sessions**: one fresh session per batch in its own worktree. It follows `implement-batch`: the approved plan, no questions, affected e2e only, a build without install, then `ship-pr`.
- **Self-review**: inside each batch, `self-review-fix` reviews the branch diff with the built-in `code-review` skill at high effort plus the `review-pr` checklist, fixes the findings, re-runs the affected tests, at most 3 rounds.

## Stages and gates

```mermaid
flowchart TD
  A[Intake: issue groups] --> B[Parallel planning: one Plan subagent per batch]
  B --> C[One decision round: owner questions, artwork list, default decisions]
  C --> D{Owner approves plan}
  D --> E1[Batch 1 session]
  E1 --> V1[Verify PR, checks, board, test and review summary]
  V1 --> E2[Batch 2 session]
  E2 --> V2[Verify]
  V2 --> E3[Batch 3 session]
  E3 --> V3[Verify]
  V3 --> F[Final report]
  subgraph Inside each batch
    I[Implement] --> T[Affected tests] --> R[self-review-fix]
    R -- findings, max 3 rounds --> I
    R -- clean --> S[ship-pr]
  end
```

Gates:

- No batch starts before the owner approves the plan.
- The next batch starts only after the orchestrator has verified the previous PR. A failed check sends the same session back to finish.
- A batch is done when its PR is open, closes its issues, the issues are **In review**, and the PR body has the test and self-review summaries.

## Resource rule

Only one session builds the app or runs Playwright at a time. The machine cannot run two `pnpm tauri build` or e2e runs side by side without flaky results. Planner subagents read only, so they may run in parallel. While a batch runs, the orchestrator stays idle: no polling, no builds. A timed check-in the owner asks for is a one-shot scheduled prompt that only reports status.

## What runs locally vs CI

Locally, in each batch session:

- `source ~/.cargo/env && pnpm check` (lint, format, types, Vitest, rustfmt, clippy, cargo tests);
- `pnpm licenses:check`;
- only the affected e2e specs (new, changed, and those that exercise the touched modules) on Chromium and WebKit: `pnpm exec playwright test <specs>`, including the axe scans in light and dark for new dialogs;
- `pnpm tauri build`, without installing the app.

On CI: the full matrix, one job per e2e group and browser (30 jobs), plus the checks above. Never call CI green before it has run on the latest commit.

## Artwork handoff

- The plan lists each picture: file name, title text, aspect, and target path in `src/assets/<dialog>/`.
- The owner drops files in `~/Downloads/smart-beat-assets/` (PNG or WebP, any size). The batch makes them transparent `.webp` with `process-asset`.
- For a picture the owner has not supplied, the orchestrator generates a look-alike of the supplied ones into the same folder with a `-generated` suffix. A batch uses the owner's file if present, otherwise the generated one, otherwise it builds an empty slot.
- Artwork never blocks a batch. The PR lists every stand-in and missing picture, and the final report asks the owner to check them and replace any that is not good.

## Kickoff prompt template

Paste this into a new session to start the workflow:

```text
Be the orchestrator session. Follow the orchestrate-batches skill
(.agents/skills/orchestrate-batches/SKILL.md) and docs/workflows/orchestrated-batches.md.

Batches, in this order:
- <batch 1 name>: #<a>, #<b>, #<c>
- <batch 2 name>: #<d>, #<e>
- <batch 3 name>: #<f>, #<g>
(or: "Group these issues yourself: #<a>-#<z>")

Branch strategy: <each batch from origin/main | stacked>.
Artwork: drop folder ~/Downloads/smart-beat-assets/. <Pictures already supplied: ...>
Check-ins: <e.g. "tell me the status at 3:24 PM", or none>.
Do not install the app. Do not merge PRs.
```

## Batch brief template

The orchestrator fills this from the approved plan and sends it as the batch session's prompt:

```text
You are the batch session for <batch name> in Smart Beat (mbalyi/smart-beat).
Read and follow <abs path>/.agents/skills/implement-batch/SKILL.md.
The plan is approved: ask no questions. For anything unclear, take the default below
and write it in the PR.

Branch: <new branch> from the latest origin/main (<or: stacked on <branch>>).

Issues, in order: #<a>, #<b>, #<c>

Owner decisions:
- <decision>

Default product decisions:
- <default>

Artwork (drop folder ~/Downloads/smart-beat-assets/):
| File | Title text | Aspect | Goes to |
| <name>.png | <text> | <3:1> | src/assets/<dialog>/logo.webp |

Per issue:
- #<a>: <approach, files, functions>
- #<b>: <approach>

Tests:
- Vitest: <files>
- Rust: <unit tests, src-tauri/tests files>
- e2e: <new and changed specs> (group <group> in e2e/groups.ts)
- Affected existing specs: <specs>

Report back, in this format:
- PR: <link>, branch <name>
- Tests run, with counts: pnpm check, licenses:check, e2e specs per browser, tauri build
- Self-review: rounds, findings, fixes
- Artwork: used, generated stand-ins, missing
- Pending: CI, board steps, anything else
```

## Failure handling

- **Session stuck or failed**: the orchestrator reads the session's state and last messages, then sends one follow-up to the same session with what is missing. It does not take over the work itself.
- **Missing pieces after the note** (no PR, issues not closed, no test or review summary, board not moved): send the same session back to finish it.
- **Batch cannot finish**: report what is done and what blocks it. Continue with the next batch only if it is independent (it does not depend on the failed batch's code). Otherwise stop and ask the owner.
- **Integration missing** (board permissions, PR monitor): continue and report the step as pending, as in `docs/ai-agents.md`.
