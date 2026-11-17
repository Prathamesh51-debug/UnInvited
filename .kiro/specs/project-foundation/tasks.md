# Implementation Plan: project-foundation

## Overview

This plan builds Day 1 of UnInvited in about 5 hours (310 minutes), in this order: the pnpm pin and root scaffold, the core package and its tests, CI, steering, hooks, the Biscuit and MCP SDK spikes, decision records, the gateway survey, and the local commit. All code is TypeScript (strict, ES2022, NodeNext) except the hook runner, which is a dependency-free `.mjs` script. Everything runs on Windows with PowerShell 7: set `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'` in every shell that runs pnpm. Each top-level task shows its time budget. Tasks marked `*` are optional tests and are the first thing to drop when a time box runs short.

## Tasks

- [x] 1. Tool check, pnpm pin, and root scaffold (about 30 min)
  - [x] 1.1 Run the tool check and pin pnpm
    - Run `node --version` and `git --version` and report the outputs (task 5.2 re-runs the version commands and records them)
    - Before any pnpm command, create the root `package.json` from design C1: `packageManager: "pnpm@10.34.9"`, `private`, `type: "module"`, `license: "MIT"`, `engines.node: ">=24.11.1"`, scripts `test` (`pnpm -r test`), `typecheck` (`pnpm -r typecheck`), `spike` (`pnpm --filter @uninvited/spikes spike`), and no dependencies
    - With `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`, run `pnpm --version` in `d:\Kiroween` and confirm it prints `10.34.9`
    - If a tool is missing or fails, report the tool and the error text to the user and stop; do not install or upgrade global tools
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 16.2_

  - [x] 1.2 Create `pnpm-workspace.yaml` and `tsconfig.base.json`
    - Package globs `packages/*`, `apps/*`, `spikes`
    - A `catalog` with exact versions of `typescript`, `vitest`, `fast-check`, and `@types/node`, taken from `npm view <pkg> version` today (for `@types/node`, the last version listed by `npm view @types/node@24 version`)
    - `tsconfig.base.json` exactly as in design C1, including `types: []`, `erasableSyntaxOnly`, and `skipLibCheck`
    - _Requirements: 2.3, 2.4, 2.5_

  - [x] 1.3 Create `.gitignore`, `.editorconfig`, `.gitattributes`, and `.nvmrc`
    - Contents from design C1; `.nvmrc` holds `24`
    - Verify that `git check-ignore -q` exits 0 for `.env.local`, `a.key`, `b.pem`, `.uninvited/k`, and `dist/x.js`
    - Verify that `git check-ignore -v .kiro/specs/project-foundation/design.md` prints nothing and exits 1
    - If a rule from outside the repository ignores `.kiro/`, stop and ask the user; never change git config
    - _Requirements: 2.6, 2.7, 3.1, 3.2, 3.3_

  - [x] 1.4 Create `LICENSE` and `README.md`
    - `LICENSE`: the MIT body copied unchanged from the SPDX template, with the copyright line `Copyright (c) 2026 <COPYRIGHT HOLDER>`
    - `README.md`: the name, a one-line pitch, a Status section (Day 1 progress, not functional yet, Node 24.11.1 or later, pnpm 10.34.9 through Corepack), and short Kiro and License sections
    - _Requirements: 4.1, 4.3_

- [x] 2. Core package with unit and property tests (about 25 min)
  - [x] 2.1 Create `packages/core` and install
    - `package.json`, `tsconfig.json`, and `vitest.config.ts` (with `setupFiles: ['./test/setup/fast-check.ts']`) from design C2; check `defineConfig`, `include`, and `setupFiles` against the installed Vitest major's docs
    - `src/index.ts` with the `Verdict` type and `combineVerdicts` (ALLOW only for a non-empty list with no DENY)
    - Run `pnpm install` to create `pnpm-lock.yaml`; if pnpm reports ignored build scripts, check whether the package works without them before allowing any in `onlyBuiltDependencies`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 16.3, 16.4_

  - [x] 2.2 Create the FC_NUM_RUNS setup file
    - `packages/core/test/setup/fast-check.ts` from design C2: `DEFAULT_NUM_RUNS = 100`, `resolveNumRuns` with the regex `^[1-9][0-9]*$` and `Number.isSafeInteger`, an error message that names `FC_NUM_RUNS` and quotes the value, and `fc.configureGlobal({ numRuns })`
    - _Requirements: 6.1, 6.2, 6.3, 6.4_

  - [x] 2.3 Write the core unit tests
    - `test/verdict.test.ts`: `[]` gives DENY, `['ALLOW','ALLOW']` gives ALLOW, `['ALLOW','DENY']` gives DENY
    - `test/num-runs.test.ts`: `undefined` and `''` give 100; `'250'` gives 250; `'0'`, `'-5'`, `'+5'`, `'05'`, `'1.5'`, `'1e3'`, `'0x10'`, `' 50'`, `'50 '`, `'abc'`, and `'9007199254740993'` throw with `FC_NUM_RUNS` in the message; `fc.readConfigureGlobal().numRuns` equals `resolveNumRuns(process.env.FC_NUM_RUNS)`
    - Run only this task's test files with `pnpm --filter @uninvited/core exec vitest run test/verdict.test.ts test/num-runs.test.ts`
    - _Requirements: 5.3, 5.4, 5.5, 5.6, 6.1, 6.2, 6.3, 6.4_

  - [x] 2.4 Write the property test for combineVerdicts
    - `test/verdict.property.test.ts`, generator `fc.array(fc.constantFrom('ALLOW', 'DENY'), { maxLength: 20 })` (includes empty arrays), no per-test `numRuns`, tag comment from the design
    - Run only this file with `pnpm --filter @uninvited/core exec vitest run test/verdict.property.test.ts`
    - **Property 1: Deny-overrides with default deny**
    - **Validates: Requirements 5.3, 5.4, 5.5**

  - [ ]* 2.5 Write the property test for the run count round trip
    - `test/num-runs.property.test.ts`; generate n in `[1, Number.MAX_SAFE_INTEGER]` and assert `resolveNumRuns(String(n)) === n`
    - Run only this file with `pnpm --filter @uninvited/core exec vitest run test/num-runs.property.test.ts`
    - **Property 2: Run count round trip**
    - **Validates: Requirements 6.2**

  - [ ]* 2.6 Write the property test for non-canonical run counts
    - Same file as 2.5; apply the design's mutations to `String(n)` (prefix `+`, `-`, `0`, or a space; suffix a space, `.0`, or `e0`; hex form) and assert a throw naming `FC_NUM_RUNS`
    - Run only this file with `pnpm --filter @uninvited/core exec vitest run test/num-runs.property.test.ts`
    - **Property 3: Non-canonical run counts are rejected**
    - **Validates: Requirements 6.3**

- [x] 3. CI workflow (about 10 min)
  - [x] 3.1 Write `.github/workflows/ci.yml`
    - Look up the latest major tag on the GitHub releases pages of `actions/checkout`, `pnpm/action-setup`, and `actions/setup-node`; the tags written in `ci.yml` are the record that task 5.2 copies into `tech.md`
    - Confirm in the current `pnpm/action-setup` README that it reads `packageManager` when `version` is omitted
    - Structure from design C3: push to `main` and `pull_request` triggers, `permissions: contents: read`, concurrency group, `ubuntu-latest`, `timeout-minutes: 15`, steps in order (checkout, `pnpm/action-setup` without `version`, `actions/setup-node` with `node-version-file: .nvmrc` and `cache: pnpm`, `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm test` with `FC_NUM_RUNS: "200"`)
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_

- [x] 4. Checkpoint: scaffold and core (about 5 min)
  - Run `pnpm test` and `pnpm -r typecheck` from the repo root; both exit 0. Ensure all tests pass, ask the user if questions arise.

- [x] 5. Steering files (about 25 min)
  - [x] 5.1 Write `.kiro/steering/product.md`
    - Front matter `inclusion: always` starting on line 1
    - Pitch, the two checks, main new idea, the six-row glossary, a Gateway survey section with the table header and a placeholder for task 12.1, a "Where UnInvited differs" placeholder, non-goals, and hackathon context (outline in design C4)
    - _Requirements: 8.1, 8.2, 8.7_

  - [x] 5.2 Write `.kiro/steering/tech.md`
    - Re-run `node --version`, `git --version`, and `pnpm --version` with `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'` and record the outputs in the Stack section, then read the action tags from `.github/workflows/ci.yml`
    - Front matter `inclusion: always`; sections from design C4: stack, packages and versions (from `pnpm list -r --depth 0`), import paths (placeholder until task 11.1), repository layout, PowerShell commands, conventions, Windows rules, and CI (the action tags from task 3.1)
    - Decision records: DR-0 complete (pnpm 10.34.9 pin; Corepack 0.34.2 needs `bin/pnpm.cjs`, which pnpm 11 and later replaced with `bin/pnpm.mjs`; evidence is the `pnpm --version` output re-run in this task); DR-1 to DR-4 as headings marked "Pending: task 11.1"
    - _Requirements: 1.2, 7.5, 8.1, 8.3, 8.7, 17.1, 17.6_

  - [x] 5.3 Write `.kiro/steering/security-invariants.md`
    - Front matter `inclusion: always`; the ten rules from design C4, each with a one-line reason; mark rule 5 (no secrets in code or logs) as enforced from Day 1
    - _Requirements: 8.1, 8.4, 8.5, 8.7_

  - [x] 5.4 Write `.kiro/steering/testing.md`
    - Front matter `inclusion: fileMatch` and `fileMatchPattern: "**/*.test.ts"`
    - Running tests (`vitest run` only), file naming, Vitest and fast-check conventions, FC_NUM_RUNS (default 100, CI 200, positive integers only), reproducing a failure from its seed and path, property IDs P1, P2, P3, and NORM, P3 running in-process with an in-memory transport, the tag format, path generator rules, and the shared-setup note
    - _Requirements: 6.4, 8.1, 8.6, 8.7_

- [x] 6. Hooks, hook runner, and journal (about 20 min)
  - [x] 6.1 Write `scripts/hooks/run-core-tests.mjs`
    - Code from design C5: a constant command string, `shell: true`, `cwd` set to the repo root from `import.meta.url`, child stdin `ignore`, `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` and `NO_COLOR=1` in the child environment, exit code forwarding, and error and signal handling
    - Verify in PowerShell that `node scripts/hooks/run-core-tests.mjs; $LASTEXITCODE` gives 0 from `d:\Kiroween` and from `d:\Kiroween\packages`
    - Verify that `$env:FC_NUM_RUNS = 'abc'; node scripts/hooks/run-core-tests.mjs; $LASTEXITCODE; Remove-Item Env:FC_NUM_RUNS` gives a non-zero code
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_

  - [x] 6.2 Write `.kiro/hooks/test-core-on-save.json`
    - The exact JSON from design C5: trigger `PostFileSave`, the matcher `packages[\\/]core[\\/].*\.ts$` with doubled backslashes for JSON, command `node scripts/hooks/run-core-tests.mjs`, timeout 120, enabled
    - Check with `node -e`, or with a throwaway script deleted afterwards, that the file parses, that the decoded matcher equals the regex text above, and that the decoded matcher gives the results below; the check exits non-zero on any mismatch (in JS string literals, write each `\` as `\\`)
    - Must match: `packages/core/src/index.ts`, `packages\core\test\verdict.test.ts`, `d:\Kiroween\packages\core\src\index.ts`, and `packages/core/src/types.d.ts`
    - Must not match: `packages/core/src/a.tsx`, `packages/core/src/a.mts`, `packages/core/src/a.js`, `packages/core-utils/x.ts`, and `spikes/biscuit/scenario.ts`
    - _Requirements: 9.1, 9.2, 9.3, 9.4_

  - [x] 6.3 Write `.kiro/hooks/kiro-journal.json` and `docs/kiro-journal.md`
    - Hook JSON from design C5: trigger `PreTaskExec`, an `agent` action with the journal prompt, no matcher, enabled
    - Journal: `docs/kiro-journal.md` with a header (purpose, entry format, the `docs/kiro-journal/` folder with one file per task, and the rule that entry files are never edited) and a Day 1 summary entry for the tasks that start before the hook exists
    - The summary covers the tasks in waves 0 to 6: 1.1–1.4, 2.1–2.4, 3.1, 5.1–5.4, 6.1, and 6.3 itself. Task 6.3 runs alone in its wave, so every other task in that list has finished when it starts. The entry describes their results, using the task checkboxes and the files they created
    - The hook applies to tasks that start after this one finishes
    - _Requirements: 11.1, 11.2, 11.3, 11.4_

  - [ ]* 6.4 Write example tests for the hook matcher
    - `scripts/hooks/matcher.test.mjs` with `node:test` and `node:assert`: read the hook JSON, check the decoded matcher string, and check the match and no-match path tables from the design's Testing Strategy
    - Change the root `test` script to `pnpm -r test && node --test "scripts/hooks/*.test.mjs"`
    - Verify with `node --test "scripts/hooks/*.test.mjs"` only. Do not run `pnpm test` or any other whole-suite run, because task 2.6 writes under `packages/core` in the same wave
    - _Requirements: 9.2, 9.3, 9.4_

- [x] 7. Checkpoint: hooks (about 5 min)
  - Make a harmless edit to a `.ts` file under `packages/core` (for example a doc comment) and confirm the test-core-on-save hook runs the core tests. Confirm that this task's instructions include the kiro-journal prompt, and write this task's entry file. If either hook does not fire, report it to the user instead of debugging past the 5 minutes. If the journal hook did not fire, still write this task's entry file. Then tell the user that Kiro may load new hooks only when a session starts, so the remaining tasks may need a new session before they get journal entries. Ensure all tests pass, ask the user if questions arise.

- [x] 8. Biscuit spike (75-minute box; switch to macaroons at minute 60 if plain Node still fails)
  - [x] 8.1 Create the spikes package and read the Biscuit API
    - First, write the line `Biscuit box start: <timestamp>` at the top of `spikes/biscuit/EVIDENCE.md`, with the timestamp from `Get-Date -Format o`
    - `spikes/package.json`, `tsconfig.json`, `vitest.config.ts`, and `test/setup/fast-check.ts` (a copy of core's) from design C6
    - Run `npm view @biscuit-auth/biscuit-wasm dist-tags`, then `pnpm --filter @uninvited/spikes add @biscuit-auth/biscuit-wasm@<latest> --save-exact`
    - Read `node_modules/@biscuit-auth/biscuit-wasm/module/biscuit.d.ts`, the tagged-template code in `module/biscuit.js` (does it bind `${value}` as a parameter?), and the repository's `examples/node`
    - Write entry E1 in `spikes/biscuit/EVIDENCE.md`: each API call to be used and the file it came from
    - _Requirements: 12.1, 16.1_

  - [x] 8.2 Implement the Biscuit scenario and CLI, and check the Node flag
    - `spikes/biscuit/scenario.ts` (`createSpikeTokens`, `withForgedRight`, `authorizeRead`, error classification) and `spikes/biscuit/cli.ts` from design C6, adjusted to the real API in E1
    - Run `pnpm spike` without the flag. If it fails with a `.wasm` load error, run `node --experimental-wasm-modules biscuit/cli.ts` in `spikes/`, and if that works, add the flag to the `spike` script
    - Record both commands, their output, exit codes, and any ExperimentalWarning lines with their stream as E2. End E2 with exactly one line, either `Plain-Node outcome: success` or `Plain-Node outcome: exit criterion hit at minute <n>`
    - Exit criterion: no ALLOW and DENY on plain Node by minute 60 means go to 8.3. Measure minute 60 from the `Biscuit box start` time at the top of `spikes/biscuit/EVIDENCE.md`, and compare that time with `Get-Date` before each new fix attempt
    - _Requirements: 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 12.10, 12.11, 12.12, 12.13, 13.1, 14.1, 14.2_

  - [x] 8.3 Run the macaroon fallback only if 8.2 hit its exit criterion
    - Decide whether the fallback runs from the `Plain-Node outcome` line at the end of E2 in `spikes/biscuit/EVIDENCE.md`, not from memory of task 8.2
    - If 8.2 succeeded: add "macaroon fallback not needed" and the reason to E2 for DR-1, and mark this task done
    - If needed: choose a library (latest release under 24 months old, first-party caveats in Node), build `spikes/macaroon/` with the same scenario, add `macaroon` to the spikes `tsconfig.json` `include` and `macaroon/**/*.test.ts` to the spikes `vitest.config.ts` `include`, point the `spike` script at it, and keep the output lines and exit codes; the Biscuit box ends at 90 minutes and the MCP box shrinks to 30
    - _Requirements: 14.1, 14.3, 14.4, 14.5, 16.1_

  - [x] 8.4 Write the Biscuit Vitest example tests and run the Vitest ladder
    - Measure the Biscuit box from the `Biscuit box start` time at the top of `spikes/biscuit/EVIDENCE.md`. The box ends at minute 75, or at minute 90 if the `Plain-Node outcome` line at the end of E2 says `exit criterion hit` (the macaroon fallback ran)
    - `spikes/biscuit/biscuit.test.ts`: ALLOW for `/case/42/notes.md` and reason `logic` for `/hr/salaries.csv` with the attenuated token; reason `logic` for `/hr/salaries.csv` with `withForgedRight(rootToken, '/')`
    - If Biscuit does not load under the default config, try the worker flag, then inlining with `vite-plugin-wasm` (add it here if needed; option names from the installed Vitest major's docs)
    - If nothing works, put `describe.skip` on the suite with a comment naming DR-1
    - Record each attempt as E3
    - _Requirements: 13.2, 13.3, 13.4, 13.5, 16.1_

  - [x] 8.5 Run the Vite load check
    - Add exact `vite` (the major that Vitest uses) and `vite-plugin-wasm` devDependencies to the spikes package; create `spikes/vite-check/index.html`, `main.ts`, and `vite.config.ts` from design C6; add the `spike:vite` script
    - Run `pnpm --filter @uninvited/spikes spike:vite` once with the plugin commented out and once with it; record both results (error text, emitted `.wasm` asset) as E4
    - Measure the Biscuit box from the `Biscuit box start` time at the top of `spikes/biscuit/EVIDENCE.md`. The box ends at minute 75, or at minute 90 if the `Plain-Node outcome` line at the end of E2 says `exit criterion hit` (the macaroon fallback ran). Once the box has ended, write notes only
    - _Requirements: 13.6, 16.1_

  - [x] 8.6 Write the property test for attenuation scope
    - `spikes/biscuit/scope.property.test.ts`, with Safe_Relative_Path and case id generators from the design
    - 10-minute box, after the 75-minute Biscuit box
    - If task 8.4 ended with the Biscuit suite skipped, write this test and skip it the same way, with a comment naming DR-1
    - Run only this file with `pnpm --filter @uninvited/spikes exec vitest run biscuit/scope.property.test.ts`, and record its run time at the default 100 runs in `spikes/biscuit/EVIDENCE.md` as evidence for DR-1 and risk R11
    - **Property 4: Attenuation narrows the spike invitation to /case/42/**
    - **Validates: Requirements 12.2, 12.3, 12.10, 12.11**

  - [ ]* 8.7 Write the property test for forged rights
    - `spikes/biscuit/widening.property.test.ts`, with forged prefixes `/`, `/hr/`, or `/` plus safe segments plus `/`
    - Run only this file with `pnpm --filter @uninvited/spikes exec vitest run biscuit/widening.property.test.ts`
    - **Property 5: Appended blocks cannot add authority**
    - **Validates: Requirements 12.12**

  - [ ]* 8.8 Write the property test for Datalog injection
    - `spikes/biscuit/injection.property.test.ts`, with strings that mix unicode text and Datalog fragments, half of them starting with `/case/42/`
    - Run only this file with `pnpm --filter @uninvited/spikes exec vitest run biscuit/injection.property.test.ts`
    - **Property 6: Request values cannot inject Datalog**
    - **Validates: Requirements 12.4, 12.13**

- [x] 9. MCP SDK spike (45-minute box)
  - [x] 9.1 Compare the SDK versions and choose v1 or v2
    - First, write the line `MCP box start: <timestamp>` at the top of `spikes/mcp/EVIDENCE.md`, with the timestamp from `Get-Date -Format o`
    - Run `npm view <pkg> version` and `npm view <pkg> dist-tags` for `@modelcontextprotocol/server`, `@modelcontextprotocol/client`, and `@modelcontextprotocol/sdk`; record them as E1 in `spikes/mcp/EVIDENCE.md`
    - Search `npm view @modelcontextprotocol/server readme` and the SDK repository docs for an in-process client-server connection (`InMemoryTransport`, "in-memory")
    - Apply the decision rule from the design (v2 only if both packages are stable 2.x and the docs describe the in-process connection) and record the choice and its evidence
    - As the last step, write `MCP box end (task 9.1): <timestamp>` on the line below `MCP box start` at the top of `spikes/mcp/EVIDENCE.md`
    - _Requirements: 15.1, 15.2, 15.3_

  - [x] 9.2 Implement the greet server and the in-process MCP test
    - First, write `MCP box start (task 9.2): <timestamp>` below the task 9.1 lines at the top of `spikes/mcp/EVIDENCE.md`, with the timestamp from `Get-Date -Format o`
    - Add the chosen SDK packages and `zod` to the spikes package with exact versions
    - `spikes/mcp/greet-server.ts` and `spikes/mcp/greet.test.ts` from design C6, adjusted to the chosen SDK's documented API (import paths and the `registerTool` input schema form)
    - The test asserts that `listTools` returns only `greet` and that `callTool` with `Ada` returns `Hello, Ada!`, and closes the client and server in `finally`
    - The v2 deadline is 30 minutes of MCP spike work. Tasks 9.1 and 9.2 do not run back to back, so in practice the deadline is 30 minutes minus the minutes task 9.1 took (from `MCP box start` to `MCP box end (task 9.1)`), counted from this task's start time. If v2 is not passing by that deadline, switch to v1 and record why as E2
    - _Requirements: 15.3, 15.4, 15.5, 15.6, 16.1_

- [x] 10. Checkpoint: spikes (about 5 min)
  - From the repo root, `pnpm test`, `pnpm -r typecheck`, and `pnpm spike` all exit 0, and `pnpm spike` prints an ALLOW line and a DENY line. Ensure all tests pass, ask the user if questions arise.

- [x] 11. Decision records (about 15 min)
  - [x] 11.1 Complete DR-1 to DR-4 and the version and import tables in `tech.md`
    - DR-1: Biscuit or macaroons, including the Vitest ladder result and the Vite check result
    - DR-2: MCP SDK v1 or v2, with exact import specifiers for the server class, client class, in-process transport, stdio server transport, and zod
    - DR-3: Node flags for plain Node, for Vitest workers, and for future `mcp.json` `args` (an empty list if none), plus whether Node prints experimental warnings and on which stream
    - DR-4: Node version (24.11.1 locally, `.nvmrc` 24, the LTS status of Node 24 and Node 26 that day, and the reason)
    - Each DR states the decision, reason, date, a short evidence excerpt, and the Evidence_Log entry ID
    - Update "Packages and versions" from `pnpm list -r --depth 0` and "Import paths" from the spike code
    - _Requirements: 13.6, 14.5, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6_

- [x] 12. Gateway survey (30-minute box)
  - [x] 12.1 Survey four gateways and write the table in `product.md`
    - When the survey begins, note the start time from `Get-Date -Format o`, and stop at 30 minutes
    - Docker MCP Gateway, Microsoft mcp-gateway, ToolHive, and Snyk Agent Scan (confirm the rename from Invariant Labs' mcp-scan and whether it has a proxy mode)
    - Rate runtime enforcement, tool pinning, delegation, and narrowing tokens as Yes, Partial, No, or Unclear, using the SurveyRow definitions in the design; give at least one source URL per product
    - Paraphrase; never copy more than 30 consecutive words from a source
    - Write two to four sentences on where UnInvited differs, based only on the table; mark anything unanswered at minute 30 as `Unclear`
    - _Requirements: 8.2, 18.1, 18.2, 18.3, 18.4, 18.5_

- [x] 13. Final checkpoint and initial commit (about 10 min)
  - [x] 13.1 Run the completion checks and finish the docs
    - `pnpm test`, `pnpm -r typecheck`, and `pnpm spike` exit 0, and `pnpm spike` prints the ALLOW and DENY lines
    - `git check-ignore -v` on the steering, hook, spec, and journal files prints nothing
    - Confirm `docs/kiro-journal.md` has the Day 1 summary and `docs/kiro-journal/` has an entry file for each task that started after task 6.3; update the README Status section if anything changed. If a task has no entry file because it started before the hook took effect, list it in this task's own entry file instead of failing the check; do not edit `docs/kiro-journal.md` for this
    - Search `packages/core` for import specifiers that start with `@biscuit-auth/`, `@modelcontextprotocol/`, `zod`, or `vite-plugin-wasm`, that are exactly `vite` or start with `vite/`, or that are relative paths into `spikes/`; expect none. `vitest` imports are allowed.
    - _Requirements: 3.2, 4.3, 11.4, 16.4, 20.1, 20.2, 20.3_

  - [x] 13.2 Create the initial commit
    - Write this task's journal entry file before staging, so the commit includes it
    - Run `git status --short` and confirm that no `.env*`, `*.key`, `*.pem`, `node_modules/`, or `dist/` entry appears
    - Stage by explicit path (the list in the design's commit procedure) and commit on `main`; if the commit fails on `user.name` or `user.email`, stop and ask the user; never run `git config`
    - Verify with `git ls-files .kiro/steering .kiro/hooks docs` and `git remote` (no output)
    - Report the `<COPYRIGHT HOLDER>` placeholder in `LICENSE`, note that CI runs only after the first push, and ask the user for the GitHub remote URL; do not add a remote or push
    - _Requirements: 4.2, 19.1, 19.2, 19.3, 19.4, 19.5, 20.4_

## Notes

- Tasks marked `*` are optional and can be skipped for a faster day. Tasks 2.4 (Property 1) and 8.6 (Property 4) are not optional. The plan requires one sample property, and Property 4 is the only required test of Requirements 12.10 and 12.11 and the main Day 1 check of risk R11 (Biscuit's default time limit) over many authorizations.
- Time boxes: Biscuit 75 minutes with the switch to macaroons at minute 60, MCP 45 minutes, survey 30 minutes. If the macaroon fallback runs, Biscuit gets 90 minutes and MCP 30. Property 4 (task 8.6) has its own 10-minute box after the Biscuit box.
- Each task runs in a separate agent with no shared memory, so every value a later task needs (versions, tags, decisions, outcomes, start times) is written to a file. Time boxes are wall clock time, measured from start times recorded with `Get-Date -Format o`.
- PowerShell: set environment variables with `$env:NAME = 'value'` and remove them with `Remove-Item Env:NAME`. The POSIX form `NAME=value command` does not work.
- Every `test` script is `vitest run`, so nothing enters watch mode.
- Versions in the design come from `npm view` on 2026-11-16. Check them again when installing and record what was installed.
- The placeholders in `product.md` (survey) and `tech.md` (DR-1 to DR-4, import paths) are filled by tasks 12.1 and 11.1.
- From the first task that starts after task 6.3, the kiro-journal hook (PreTaskExec) tells the agent doing each task to write one entry file in `docs/kiro-journal/`. This applies once Kiro has loaded the hook, which task 7 checks. One file per task keeps parallel tasks from overwriting each other's entries. The core test hook runs whenever the agent saves a `.ts` file under `packages/core`.
- Nothing in this plan adds a git remote, pushes, or changes git config.
- Each task references requirements for traceability. Property tests validate universal properties; unit tests cover specific examples and edge cases.
- Tasks that run `pnpm install` or `pnpm add` (2.1, 8.1, 8.3 if the fallback runs, 8.4 if it adds a plugin, 8.5, and 9.2) never share a wave with tasks that run tests, because pnpm relinks `node_modules` during an install and a parallel test run can fail randomly. A task that writes a test file while another task in the same wave writes test files in the same package runs only its own test files (`pnpm --filter <package> exec vitest run <its files>`), not the whole suite. Whole-suite runs (task 6.1's runner checks and the checkpoint tasks) never share a wave with a task that writes under `packages/core`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4"] },
    { "id": 2, "tasks": ["2.1", "3.1", "5.1", "5.3", "5.4"] },
    { "id": 3, "tasks": ["2.2", "5.2"] },
    { "id": 4, "tasks": ["2.3", "2.4"] },
    { "id": 5, "tasks": ["6.1"] },
    { "id": 6, "tasks": ["6.3"] },
    { "id": 7, "tasks": ["2.5", "6.2"] },
    { "id": 8, "tasks": ["2.6", "6.4"] },
    { "id": 9, "tasks": ["4"] },
    { "id": 10, "tasks": ["7"] },
    { "id": 11, "tasks": ["8.1"] },
    { "id": 12, "tasks": ["8.2"] },
    { "id": 13, "tasks": ["8.3"] },
    { "id": 14, "tasks": ["8.4"] },
    { "id": 15, "tasks": ["8.5"] },
    { "id": 16, "tasks": ["8.6", "8.7", "8.8", "9.1"] },
    { "id": 17, "tasks": ["9.2"] },
    { "id": 18, "tasks": ["10"] },
    { "id": 19, "tasks": ["11.1", "12.1"] },
    { "id": 20, "tasks": ["13.1"] },
    { "id": 21, "tasks": ["13.2"] }
  ]
}
```
