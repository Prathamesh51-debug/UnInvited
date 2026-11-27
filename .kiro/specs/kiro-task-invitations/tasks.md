# Implementation Plan: kiro-task-invitations

## Overview

Build the pure scope deriver, the `task-scope`, `task-start`, and `task-end` commands, the `check --spend` option, the guard changes, the hook launchers, and the docs. Each correctness property in `design.md` is its own required task. Follow `testing.md` for test conventions.

## Tasks

- [x] 1. Scope derivation
  - [x] 1.1 Implement `packages/gateway/src/task-scope.ts`
    - Export `TaskScope`, `RejectReason`, `BASELINE_PREFIXES`, `PROTECTED_PREFIXES`, `extractTaskBlock`, and `deriveTaskScope` as pure functions (no clock, environment, or file access)
    - Read only the Task_Block, take backticked relative paths and `_Files:_` items as candidates, apply the rejection rules, widen files to the parent directory, minimize, sort, and cap at 32
    - Fall back to spec-level `_Packages:_` lines when the block yields nothing, and add `/docs/kiro-journal/` only to a non-empty scope
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.4_

  - [x] 1.2 Write property test for derived scope bounds
    - **Property 1: Derived scope stays inside the workspace and outside protected directories**
    - **Validates: Requirements 1.4, 1.5, 2.1, 2.2, 2.3**

  - [x] 1.3 Write property test for deterministic derivation
    - **Property 5: Scope derivation is deterministic**
    - **Validates: Requirements 1.8**

  - [x] 1.4 Write unit tests for scope derivation
    - Cover `_Files:_` items, `_Packages:_` fallback, baseline rule, `root_file`, `protected`, `covers_protected`, and the 32-entry cap
    - _Requirements: 1.2, 1.3, 1.6, 1.7, 2.2, 2.3, 2.4_

- [x] 2. Budget spending in `check`
  - [x] 2.1 Add `check --spend`
    - Export `spend` from `packages/gateway/src/authority-check.ts` and use it from the gateway and from `check` in `cli.ts`
    - After ALLOW, charge every block that declares a budget; print `DENY budget` and exit 1 when exceeded; exit 3 on a usage store error; leave output and exit codes unchanged without `--spend`
    - Add unit tests for the three outcomes and the unchanged default
    - _Requirements: 8.1, 8.2, 8.3, 8.4_

- [x] 3. Task commands
  - [x] 3.1 Implement `packages/gateway/src/task-token.ts` and wire it in `cli.ts`
    - `task-scope` with `--json` and exit codes 0, 1, 2; it reads no key and writes no file
    - `task-start` with default and bounded expiry and call budget, `--workspace-wide`, owner-only `.uninvited/task-token` (delete the file and exit 3 if restriction fails), `TaskState` file with no token text, scope summary without token text, empty-scope state and exit 1, and revoking a leftover active token first
    - `task-end` revoking the last block id, deleting the token file, writing state `ended`, and printing `no active task` with exit 0 when none exists
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 5.1, 5.3_

  - [x] 3.2 Write property test for revocation
    - **Property 3: A revoked task token is denied**
    - **Validates: Requirements 5.1, 5.2, 4.7**

  - [x] 3.3 Write example tests for the task commands
    - Cover `task-scope` output and exit codes, state file contents, bound rejections (exit 2), empty scope, workspace-wide, leftover revoke, file mode on POSIX, and absence of token text in all output
    - _Requirements: 3.1, 3.3, 3.4, 4.2, 4.3, 4.5, 4.6, 4.7, 4.8, 5.2, 5.3_

- [x] 4. Guard and hooks
  - [x] 4.1 Update `scripts/hooks/guard-write-lib.mjs` and `guard-write.mjs`
    - Add `PROTECTED` and `isProtected`, and extend `decide` with the order: path, cwd, resource, protected, state, token, check
    - Pick `task-token` when state is `active`, else the existing token sources; run `check ... --spend --config`
    - Block on `empty`, `unlocated`, `error`, or unreadable state, and on revoked, exhausted, store error, or failure; messages carry no token text, name the widening options, and end with the write-only statement
    - Update the `.d.mts` file and add unit tests, including equality of the protected list with `task-scope.ts`
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_

  - [x] 4.2 Implement `scripts/hooks/task-hook-lib.mjs` with `.d.mts`
    - `locateTask` tries event fields, then `UNINVITED_TASK`, then the single `- [-]` leaf task; paths must resolve under `.kiro/specs/`; none or several matches return `undefined`
    - Add unit tests for each order step and the ambiguous case
    - _Requirements: 6.1_

  - [x] 4.3 Add the launchers and hook files
    - `scripts/hooks/task-start.mjs` and `task-end.mjs` using Node built-ins only, `process.execPath`, an argument array, `shell: false`, stdin `'ignore'`, and the repo root from `import.meta.url`; always exit 0 and print no token
    - On no locator result, write state `unlocated` through the internal state-only flag of `task-start`
    - `.kiro/hooks/uninvited-task-start.json` (`PreTaskExec`) and `uninvited-task-end.json` (`PostTaskExec`) with `enabled: false`
    - Add a source-scan test and a hook JSON field test
    - _Requirements: 6.2, 6.3, 6.4, 6.5, 6.6_

  - [x] 4.4 Write property test for guard containment
    - **Property 2: Every allowed write lies under a derived prefix**
    - **Validates: Requirements 7.1, 7.2, 2.2**

  - [x] 4.5 Write property test for guard and authority agreement
    - **Property 4: Guard decision equals authority decision**
    - **Validates: Requirements 7.1, 7.3, 7.4**

- [x] 5. Documentation and manual verification
  - [x] 5.1 Update `README.md` and `.kiro/steering/tech.md`
    - README: enabling the three hooks, reviewing scope with `task-scope`, the `--workspace-wide` override, and that shell is not guarded
    - `tech.md`: add the new files and commands to the layout and command lists
    - Keep token text out of both files
    - _Requirements: 9.1, 9.3, 9.4_

  - [x] 5.2 Add the manual IDE verification checklist to `docs/kiro-demo.md`
    - One step with an expected result for each unverified item in `design.md`: task trigger stdin fields, `[-]` marking before `PreTaskExec`, `PostTaskExec` on a failed or stopped task, and Kiro's own spec-file edits through the `write` tool
    - Add a step each for the enabled-hooks flow: an in-scope write allowed, an out-of-scope write blocked, and the token revoked after the task
    - Keep token text out of the checklist and the journal entries
    - _Requirements: 9.2, 9.4_

- [-] 6. Final checkpoint - Ensure all tests pass
  - Run `pnpm -r typecheck` and `pnpm test`, and ask the user if questions arise.

## Notes

- Each task makes at most 2 commits, with its journal entry in the same commit as the work.
- Every property test follows `testing.md`: no `numRuns`, a `Property <n>` title, and the `// Feature: kiro-task-invitations, Property <n>: <title>` comment.
- Tests use temp directories and injected dependencies, and never touch `~/.uninvited`.
- Nothing here guards shell (security invariant 9).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "4.1", "4.2"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "3.1", "4.4", "4.5"] },
    { "id": 2, "tasks": ["3.2", "3.3", "4.3"] },
    { "id": 3, "tasks": ["5.1", "5.2"] }
  ]
}
```
