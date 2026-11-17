# Kiro journal

This journal records how Kiro features helped build UnInvited for Kiroween 2026: which features each spec task used, and which bugs property-based tests caught.

The kiro-journal hook (`.kiro/hooks/kiro-journal.json`) is a `PreTaskExec` hook with an agent action. Before a spec task starts, Kiro adds the journal prompt to the instructions of the sub-agent that does the task, and that sub-agent writes one entry file when it has finished. The hook uses `PreTaskExec` rather than `PostTaskExec` because a `PostTaskExec` prompt reaches the coordinating agent, which has no file-writing tools.

- Entries are files in `docs/kiro-journal/`, one per task, named `YYYY-MM-DD-<spec name>-<task id>.md` with the date the entry is written, for example `2026-11-17-project-foundation-8.6.md`. If the name is taken, the agent adds `-2`, `-3`, and so on.
- One file per task keeps tasks that run in parallel from overwriting each other's entries.
- Entry files are never edited after they are written. The journal step doesn't edit this file either; it holds only this header and the Day 1 summary.
- Entries must not contain secrets, tokens, keys, or API keys.
- The Day 1 summary below covers the tasks that started before the hook existed. If a later task starts before Kiro has loaded the hook, it has no entry file, and task 13.1 lists it in its own entry.

Each entry has this format:

```text
## YYYY-MM-DD: <spec name> task <task id> <task title>
- Kiro features: <feature>: <how it helped>
- PBT catches: <property>: <shrunk counterexample>, or none
- Notes: <optional>
```

An entry has one Kiro features line for each feature that helped (specs, steering, hooks, MCP, property-based testing, powers) and stays under 12 lines. Notes is at most one line, and it says so if the task failed or stopped early.

## 2026-11-17: project-foundation Day 1 summary (tasks 1.1–1.4, 2.1–2.4, 3.1, 5.1–5.4, 6.1, and 6.3)

These tasks ran in waves 0 to 6 of Kiro's spec task runner, before the journal hook existed. All of them except 6.3 are checked off in `.kiro/specs/project-foundation/tasks.md`. Task 6.3 wrote the hook and this file.

- Results:
  - 1.1 Tool check and pnpm pin: Node v24.11.1, git 2.52.0.windows.1, and pnpm 10.34.9. The root `package.json` pins pnpm with `packageManager`, because Corepack 0.34.2 can't launch pnpm 11 or later (DR-0 in `.kiro/steering/tech.md`).
  - 1.2 Workspace: `pnpm-workspace.yaml` (catalog: typescript 7.0.2, vitest 5.1.0, fast-check 4.10.2, @types/node 24.19.2) and `tsconfig.base.json` (strict, NodeNext).
  - 1.3 Repo settings: `.gitignore` (the `git check-ignore` checks pass, and `.kiro/` is not ignored), `.editorconfig`, `.gitattributes` (LF line endings), and `.nvmrc` (`24`).
  - 1.4 Docs: the MIT `LICENSE`, whose copyright holder is still a placeholder, and `README.md`.
  - 2.1–2.2 Core package: `@uninvited/core` installs and typechecks with TypeScript 7.0.2, and `test/setup/fast-check.ts` applies `FC_NUM_RUNS` (default 100).
  - 2.3–2.4 Core tests: 18 unit tests pass, and Property 1 (deny-overrides with default deny) passed 100 runs.
  - 3.1 CI: `.github/workflows/ci.yml` uses `actions/checkout@v7`, `pnpm/action-setup@v6`, and `actions/setup-node@v7`. It runs only after the first push.
  - 5.1–5.4 Steering: `product.md`, `tech.md`, and `security-invariants.md` are always included, and `testing.md` is included for `**/*.test.ts` files.
  - 6.1 Hook runner: `scripts/hooks/run-core-tests.mjs` exits 0 when run from the repo root and from `packages`, and 1 with `FC_NUM_RUNS=abc`. The Notes line below describes a bug that task 6.1 found and fixed.
  - 6.3 Journal: `.kiro/hooks/kiro-journal.json` and this file. The hook applies to tasks that start after task 6.3 finishes.
- Kiro features:
  - Specs: the design-first spec (design, then requirements, then tasks) gave exact file contents, such as `tsconfig.base.json`, the hook JSON, and the runner script, so the tasks copied them rather than redesigning them.
  - Spec task runner: ran each task in its own sub-agent, in parallel waves; wave 2 ran tasks 2.1, 3.1, 5.1, 5.3, and 5.4 at once.
  - Steering: from wave 4 on, every sub-agent got the always-included files automatically, with the product terms, pinned versions, Windows rules, and security rules; `testing.md` loads only when a `*.test.ts` file is in context.
  - Property-based testing: the spec's Property 1 became a fast-check test that compares `combineVerdicts` with a reference model on random verdict lists, including the empty list. Kiro records its PBT status as passed.
  - Hooks: the kiro-journal hook gives each later task's sub-agent the journal prompt, so the agent that did the work writes the entry.
  - MCP and powers: not used yet.
- PBT catches: none.
- Notes: a manual failure-injection check in task 6.1 (pointing `ComSpec` at a missing `cmd.exe`) found a bug in the design's runner code: a failed start exited with the negative errno -4058 instead of 1 (Requirement 10.5). The `'close'` handler now forwards only exit codes of 0 or higher and uses 1 otherwise.
