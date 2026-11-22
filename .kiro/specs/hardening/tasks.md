# Implementation Plan: hardening

## Overview

Add the secret scanner and smoke script as tested `.mjs` libraries, wire them into CI and a scheduled workflow, then do the docs and freeze. Set `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'` before `pnpm`. Commit each piece by explicit path, never push. Scripts use Node built-ins only; tests import them by relative path as `write-guard.test.ts` does, with a `.d.mts` file for typecheck.

## Tasks

- [x] 1. Secret scanner
  - [x] 1.1 Implement the scanner library and CLI
    - Create `scripts/secret-scan-lib.mjs` (+ `.d.mts`) with `scanLine`, `scanPath`, `isAllowedPath` and the rules from the design, and `scripts/scan-secrets.mjs` (spawn git without a shell, stdin ignored, stream `git log --all -p`, second pass for added paths, exit codes 0, 1, 2, no matched text in output).
    - Create `scripts/secret-scan-allow.json` as `{ "paths": [], "strings": [], "reasons": {} }`.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.10_

  - [x] 1.2 Write property tests for the scanner
    - In `packages/gateway/test/secret-scan.property.test.ts`, one test per property, titled `Property <n>: ...` with the `// Feature: hardening, Property <n>: ...` comment.
    - **Property 1: Marker detection** (Validates: Requirements 2.1, 2.2)
    - **Property 2: Long token detection** (Validates: Requirements 2.3)
    - **Property 3: Allowlist soundness** (Validates: Requirements 2.5, 2.6)
    - **Property 4: Env and key file paths** (Validates: Requirements 2.4)
    - **Property 5: Output never contains the secret** (Validates: Requirements 2.7)

  - [x] 1.3 Write unit tests for the CLI
    - In `packages/gateway/test/secret-scan.test.ts`: temp git repo with a secret added then removed (exit 1), a clean repo (exit 0), an allowlisted fixture (exit 0), a bad flag (exit 2); a source check that imports are `node:` only and no `shell: true`.
    - _Requirements: 2.8, 2.10_

  - [x] 1.4 Make the real repository pass
    - Run `node scripts/scan-secrets.mjs`. For each Finding, decide if it is a real secret (stop and report it to the user, do not allowlist) or a deliberate fixture. Add the narrowest allowlist entry (exact string preferred over path) with a `reasons` entry. Add a test in `secret-scan.test.ts` that runs the scanner on the repository and expects exit 0 (skip when `.git` is absent).
    - _Requirements: 2.5, 2.6, 2.9_

- [x] 2. Smoke script
  - [x] 2.1 Implement the smoke library and CLI
    - Create `scripts/smoke-lib.mjs` (+ `.d.mts`) with `runSmoke` and the four checks, `Origin` header, `AbortSignal.timeout`, and `scripts/smoke.mjs` (PASS/FAIL lines, exit 0, 1, 2).
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9_

  - [x] 2.2 Write property test for the smoke verdicts
    - In `apps/dashboard-server/test/smoke.property.test.ts` with a stub `fetchImpl`.
    - **Property 6: Smoke verdict follows the traces** (Validates: Requirements 3.3, 3.4)

  - [x] 2.3 Write unit tests with a local server
    - In `apps/dashboard-server/test/smoke.test.ts`: `startHarness` with a stub runner that returns a trace with one `DENY` step gives four passes; stub `node:http` servers cover 500 on healthz, missing CSP, 4 scenarios, no `DENY`, and a non-answering server with a 200 ms timeout; CLI exit codes 0, 1, 2. Confirm the harness accepts the `Origin` the script sends; if not, send the harness's allowed origin.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_

- [x] 3. Workflows
  - [x] 3.1 Add the `secrets` job to `ci.yml`
    - Job `secrets`: `ubuntu-latest`, `timeout-minutes: 15`, checkout with `fetch-depth: 0`, setup-node with `node-version-file: .nvmrc`, `node scripts/scan-secrets.mjs`. Keep the top-level `permissions: contents: read`.
    - _Requirements: 2.11_

  - [x] 3.2 Add `.github/workflows/smoke.yml`
    - `schedule` `*/30 * * * *` and `workflow_dispatch`, `permissions: contents: read`, `timeout-minutes: 5`, checkout, setup-node, `node scripts/smoke.mjs https://uninvited.onrender.com`.
    - _Requirements: 3.10_

  - [x] 3.3 Write the workflow text test
    - In `apps/dashboard-server/test/deploy-files.test.ts` (extend) or a new `workflows.test.ts` beside it: assert permissions, timeouts, `fetch-depth: 0`, the cron string and `workflow_dispatch`.
    - _Requirements: 2.11, 3.10_

- [x] 4. Dependency hygiene
  - [x] 4.1 Audit and pin
    - Run `pnpm audit --prod`; keep the summary or error text for task 6.1. Then try `gh --version` and `gh api` tag lookups for the three actions (follow annotated tags to the commit). If every lookup works, replace tag references in `ci.yml` and `smoke.yml` with `@<sha> # <tag>`, update the comment lines in `ci.yml`, and run `pnpm -r typecheck`. Otherwise change nothing and keep the reason for task 6.1. Add no dependencies.
    - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 5. README
  - [x] 5.1 Add the live URL and limitations
    - In `README.md`, add the Live_URL link within the first ten lines (after the intro paragraphs), and a "Non-goals and limitations" section before `## Kiro` with the five statements from requirement 1. Keep it factual and consistent with `product.md` and invariant 9. Add a text assertion for the heading and URL to an existing docs test or `workflows.test.ts`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8_

- [x] 6. Freeze and steering
  - [x] 6.1 Write `docs/freeze.md` and update `tech.md`
    - Create `docs/freeze.md` with the date, frozen areas, the rule, the audit result and the pinning outcome from task 4.1.
    - In `.kiro/steering/tech.md`, add `scan-secrets.mjs`, `smoke.mjs`, their libs and `smoke.yml` to the layout, the `secrets` job to the CI section, and the two commands to the Commands block (if SHAs were pinned, change the "possible later hardening step" sentence).
    - _Requirements: 4.1, 4.3, 5.1, 5.2, 5.3_

- [-] 7. Final checkpoint
  - Ensure all tests pass, ask the user if questions arise: run `pnpm -r typecheck`, `pnpm test`, `node scripts/scan-secrets.mjs`, then commit each piece separately (scanner, smoke, workflows, README, freeze and steering).

## Notes

- `pnpm audit` and `gh api` may need network or login; the fallbacks are in task 4.1.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "5.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "2.3", "3.2"] },
    { "id": 2, "tasks": ["1.4", "3.1"] },
    { "id": 3, "tasks": ["3.3", "4.1"] },
    { "id": 4, "tasks": ["6.1"] }
  ]
}
```
