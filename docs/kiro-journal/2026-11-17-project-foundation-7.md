## 2026-11-17: project-foundation task 7 Checkpoint: hooks (about 5 min)
- Kiro features:
  - Hooks: saving `packages/core/src/index.ts` with the agent's edit tool fired test-core-on-save. The session transcript logged a `ContextualHookInvoked` event (`test-core-on-save`, `runCommand`, status `completed`) 1.1 s after the save, and the core Vitest cache (`results.json`) was rewritten 1.0 s after the save with all 3 test files passing. The hook's output was not attached to the edit tool's result. The kiro-journal `PreTaskExec` hook delivered the prompt for this entry, so both hooks are loaded in this session.
  - Specs: task 7 in `tasks.md` set the check and its 5-minute box, and the design's PostFileSave sequence diagram (save, matcher, runner, pnpm, Vitest) showed where to look for evidence.
  - Steering: `tech.md` supplied the filtered test and typecheck commands with `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, and its Windows rule about hook grandchildren prompted a check for leftover `node` processes (none).
  - Property-based testing: Property 1 (deny-overrides with default deny) passed again at the default 100 runs, and Kiro's PBT status for task 2.4 was refreshed to passed.
- PBT catches: none.
- Notes: the edit changed "may replace it." to "may replace this function." in the `combineVerdicts` doc comment; `pnpm --filter @uninvited/core test` then passed 19 of 19 tests and `typecheck` exited 0 (an earlier test run returned early in the shell tool with code -1, and the Vitest cache shows that it passed).
