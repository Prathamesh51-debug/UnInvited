# Implementation Plan: demo-fixes

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Make sure that each prompt builds on the previous prompts, and ends with wiring things together. There should be no hanging or orphaned code that isn't integrated into a previous step. Focus ONLY on tasks that involve writing, modifying, or testing code.

## Overview

Six top-level tasks. Task 1 verifies the uncommitted Codex tree and fixes only what fails, in isolation. Tasks 2-6 each fix a disjoint set of bugs grouped so that no two tasks in the same wave write the same file (`GatewayPanel.tsx` is edited by Task 2 only; `decision.ts`/`authority-check.ts`/`proxy.ts` by Task 3 only; `invitation-spec.ts` and its console call sites by Task 4 only; core guard files by Task 5 only; demo/identity and doc-count updates by Task 6, after every other task's named case or reason code exists). Every task keeps the 26 security invariants and fails closed on uncertainty, per `.kiro/steering/security-invariants.md`.

## Tasks

- [x] 1. Verify the Codex working tree
  - Run, in order: `pnpm install --frozen-lockfile`; `pnpm -r typecheck`; `pnpm -r build`; `pnpm --filter @uninvited/dashboard build:console`; `pnpm test`; `pnpm test` with `$env:FC_NUM_RUNS = '200'`; `pnpm attack-suite`; `node scripts/scan-secrets.mjs`.
  - For any failure, rerun that package's test files alone (`pnpm --filter <pkg> exec vitest run <files>`) before deciding it is real; apply the minimal fix needed to make the Codex tree's own tests pass, touching only the file(s) the failure points to.
  - Confirm `pnpm attack-suite` reports every case matching its declared result and leaves `docs/attack-results.md` byte-for-byte unchanged; confirm `scan-secrets.mjs` exits 0.
  - Read the Codex diff (`git status --short`, `git diff` against `main`) against every rule in `.kiro/steering/security-invariants.md` and report any rule it appears to violate.
  - Do not modify any file under `.kiro/specs/` other than `.kiro/specs/demo-fixes/`; do not delete `docs/codex-defensive-audit.md`.
  - Report the test count for every package `pnpm test` ran.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_

- [x] 2. Fix the hosted Gateway panel (B1, B3, B4, B6)
  - [x] 2.1 Split demo `available`/`present` and correct the backend
    - In `packages/gateway/src/console/types.ts`, change `HostedWorkspaceInfo.demo` to `{ available: boolean; present: boolean; changed: boolean }`.
    - In `packages/gateway/src/hosted/backend.ts`, change `info()` to compute `present` from whether this workspace's stored server list has a server at `DEMO_SERVER_URL`, and `available` from `demo !== undefined`.
    - _Requirements: 2.1, 2.4_

  - [ ]* 2.2 Write a property test for demo presence
    - In `packages/gateway/test/hosted-backend.property.test.ts` (or the existing hosted-backend property test file): generate combinations of whether a Demo_Server upstream is configured and whether the workspace's stored config has a demo server, assert `present` tracks only the stored config.
    - **Property 1: Demo presence reflects only this workspace's stored config**
    - **Validates: Requirements 2.4**

  - [x] 2.3 Fix `DemoControls` and `GatewayPanel` in one pass: availability, quarantine text, and stale-load race
    - In `apps/dashboard/src/console/hosted/GatewayPanel.tsx`: read `info.hosted?.demo ?? { available: false, present: false, changed: false }` and switch the Add-button/Checkbox branch on `present` (unchanged branch logic, corrected field).
    - Change the Changeling help paragraph to say re-approving in the Tools view clears the quarantine, removing the "turn it off to go back" sentence.
    - Add a monotonic `loadSeq` ref in `GatewayPanel`; in `load()`, capture the sequence number before awaiting, and discard the result (do not call `setInfo`/`setEntries`/`setError`) if a newer `load()` call has already started.
    - _Requirements: 2.2, 2.3, 4.1, 4.2, 5.1, 5.2, 5.3_

  - [ ]* 2.4 Write unit and property tests for 2.3
    - Example tests: `present=false` renders the Add button; `present=true` renders the checkbox; the quarantine help text names the Tools view and does not mention unticking the checkbox.
    - Property test in `apps/dashboard/test/gateway-panel.property.test.ts` using deferred promises resolved in a fast-check-generated order: the rendered checkbox always matches the `demo.changed` value of whichever `load()` call started last.
    - **Property 3: The checkbox always reflects the most recently resolved load**
    - **Validates: Requirements 5.1, 5.2, 5.3**

  - [x] 2.5 Hide "keep token" in hosted mode and base the message on `tokenKept`
    - In `apps/dashboard/src/console/InvitationsView.tsx`, thread a `hosted: boolean` prop (from its caller) and wrap the "Keep this token" checkbox in `{!hosted && (...)}`.
    - Change the post-creation message to read `created.view.tokenKept` instead of the local `keep` state.
    - _Requirements: 7.1, 7.3_

  - [ ]* 2.6 Write unit and property tests for 2.5
    - Example tests: hosted renders no checkbox; non-hosted renders it.
    - Property test: for generated combinations of requested `keepToken` and server-returned `tokenKept`, the confirmation message matches `tokenKept` only.
    - **Property 5: The confirmation message depends only on the server's reported `tokenKept`**
    - **Validates: Requirements 7.2**

- [x] 3. Accept `alias/tool` and `alias__tool` in invitation input (B2)
  - [x] 3.1 Add the shared normalizer and wire both backends
    - In `packages/gateway/src/invitation-spec.ts`, add `normalizeToolKey(raw: string): string` accepting `alias/tool` or `alias__tool` and returning the canonical `alias__tool` form, throwing `SpecInputError` (mapped to `tools_invalid`) otherwise.
    - Call `normalizeToolKey` on every tool-key string in the local console backend's and `packages/gateway/src/hosted/backend.ts`'s invitation-creation and narrowing paths, before any `Authority` call.
    - _Requirements: 3.1, 3.2, 3.3, 3.4_

  - [ ]* 3.2 Write a property test for normalization
    - In `packages/gateway/test/invitation-spec.property.test.ts`: generate aliases matching `SERVER_RE` and tool names matching `TOOL_RE`; assert the `alias/tool` and `alias__tool` forms both normalize to the same canonical string, and strings matching neither pattern are rejected with `tools_invalid`.
    - **Property 2: Tool-key normalization is total and idempotent on its accepted domain**
    - **Validates: Requirements 3.1, 3.3, 3.4**

  - [x] 3.3 Fix console copy and docs
    - Update the `tools_invalid` message in `apps/dashboard/src/console/consoleApi.ts` and the tools-field label in `apps/dashboard/src/console/InvitationsView.tsx` to describe both accepted forms.
    - Update any sentence in `docs/console.md` or `docs/usage.md` describing the invitation tool-key form to match.
    - _Requirements: 3.5, 3.6_

- [x] 4. Add the `budget_exhausted` reason code (B5)
  - [x] 4.1 Add the reason code and fix `spend()`
    - In `packages/gateway/src/decision.ts`, add `'budget_exhausted'` to `ReasonCode`.
    - In `packages/gateway/src/authority-check.ts`, change `spend()` to return `'budget_exhausted'` when `spendBudgets` returns `'exhausted'`, and keep returning `'authority_denied'` when it returns `'error'`.
    - In `packages/gateway/src/proxy.ts`, add a `budget_exhausted` case to `deniedText`.
    - _Requirements: 6.1, 6.2, 6.3, 6.4_

  - [ ]* 4.2 Write a property test for the reason-code mapping
    - In `packages/gateway/test/authority-check.property.test.ts` (existing file or new): generate budget lists and usage-store behaviors (increments succeeding to a point, or throwing); assert `spend()`'s return matches `spendBudgets`'s outcome as specified.
    - **Property 4: Budget exhaustion and store errors map to distinct, stable reason codes**
    - **Validates: Requirements 6.2, 6.3**

  - [x] 4.3 Add the dashboard label and update existing budget-exhaustion assertions
    - Add a `budget_exhausted` entry to the dashboard's reason-code label map (alongside `authority_denied`).
    - In `packages/scenarios/src/attack/cases/budget-network-input.ts`, change any case asserting `authority_denied` for a declared-budget exhaustion to assert `budget_exhausted`; leave store-error cases asserting `authority_denied`.
    - Add `budget_exhausted` to any reason-code list in `docs/` (for example `docs/approval.md`, if it enumerates reason codes).
    - _Requirements: 6.5, 6.6, 6.8_

  - [ ]* 4.4 Write a unit test for `deniedText` and the dashboard label
    - Assert `deniedText` produces a distinct message for `budget_exhausted` versus `authority_denied`, and the dashboard label map has an entry for `budget_exhausted`.
    - _Requirements: 6.4, 6.5_

- [x] 5. Fix the response guards: hidden text, secret scan, link defuse (G1, G2, G3, B8)
  - [x] 5.1 Keep only real flag bodies in `stripHiddenText`
    - In `packages/core/src/hidden-text.ts`, add `ALLOWED_TAG_BODIES` (`gbeng`, `gbsct`, `gbwls`) and a body-decoding check; only keep a well-formed, terminated tag run whose decoded body is in that set, stripping every other run exactly as malformed runs are already stripped.
    - _Requirements: 10.1, 10.2, 10.4_

  - [ ]* 5.2 Write property and example tests for the hidden-text fix
    - In `packages/core/test/hidden-text.property.test.ts`: a property generating well-formed tag runs with random bodies excluding the three allowed strings, asserting they are stripped; a property generating malformed/unterminated runs, asserting unchanged (still stripped) behavior.
    - **Property 6: Only the three real flag bodies survive hidden-text stripping**
    - **Validates: Requirements 10.1, 10.2, 10.4**
    - Add three example tests, one per real flag sequence (England, Scotland, Wales), asserting `stripHiddenText` is the identity on each.

  - [x] 5.3 Make the secret scan report truncation and deny on it
    - In `packages/core/src/secret-scan.ts`, change `detectSecrets` to return `{ findings, truncated }`, setting `truncated = true` at each of the three existing limit-check early-return/break sites instead of silently stopping.
    - In `packages/gateway/src/decision.ts` and `packages/gateway/src/proxy.ts`, update the secret-guard wiring so `decideCall` denies with `secret_in_arguments` when `findings.length > 0 || truncated`, only while the secret guard is enabled.
    - _Requirements: 11.1, 11.2, 11.4_

  - [ ]* 5.4 Write a property test for the secret-guard fix
    - In `packages/core/test/secret-scan.property.test.ts`: generate arguments shaped to exceed `SECRET_LIMITS.chars`, `.nodes`, and `.depth` independently (with and without a planted secret past the limit), and ordinary small inputs; assert denial matches "a finding exists or truncated is true" while enabled, and never denies for this reason while disabled.
    - **Property 7: The secret guard denies exactly when a secret is found or the scan is incomplete**
    - **Validates: Requirements 11.1, 11.2, 11.4**

  - [x] 5.5 Make the link defuser report truncation and deny on it
    - In `packages/core/src/link-defuse.ts`, add `defuseLinksChecked(s, mode, allowHosts?)` returning `{ text, truncated }`, setting `truncated` when `s.length > MAX_CHARS` or when the work budget is exhausted before the scan finishes; keep `defuseLinks` as the existing total function other callers use.
    - In `packages/gateway/src/result-guards.ts`, call `defuseLinksChecked` instead of `defuseLinks` when the link guard is enabled, and have the proxy deny the result (instead of forwarding) when `truncated` is true.
    - _Requirements: 12.1, 12.2, 12.3_

  - [ ]* 5.6 Write a property test for the link-guard fix
    - In `packages/core/test/link-defuse.property.test.ts`: generate text exceeding `MAX_CHARS`, text within `MAX_CHARS` constructed to exhaust the work budget, and ordinary text; assert denial matches "length exceeds MAX_CHARS or truncated is true" while enabled, and never denies for this reason while disabled.
    - **Property 8: The link guard denies exactly when defusing could not fully process the text**
    - **Validates: Requirements 12.1, 12.2, 12.3**

  - [x] 5.7 Fix the first-run checklist's mapped-step text (B8)
    - In `apps/dashboard/src/console/FirstRunChecklist.tsx`, change the `mapped` step's text to "Map a resource argument to at least one tool (Tools tab)", matching its existing `perServer.some` check.
    - _Requirements: 9.1, 9.2_

  - [ ]* 5.8 Write a unit test for the checklist text
    - Assert the rendered `mapped` step text matches the `some`-based wording.
    - _Requirements: 9.1, 9.2_

- [x] 6. Fix the hosted Changeling identity mismatch, add attack cases, update docs, and run the final checkpoint (B7, G1-G3 cases, docs)
  - [x] 6.1 Investigate and fix (or message-only fix) the hosted Changeling identity level
    - Trace why `createDemoUpstream`'s `changeling` flag (set before the client's first connection) produces a server-level `identity_changed` instead of a tool-level field diff, referencing `.kiro/specs/tool-identity` and `.kiro/specs/gateway-pinning`.
    - If a fix exists that shows the tool-level diff without weakening either check (for example, restructuring `apps/dashboard-server/src/hosted/demo.ts` so `connect()` always starts unchanged and a new `setChangeling(changed)` method triggers the description change after the gateway's client has already connected and listed), apply it, keeping the existing `connect(changeling)` call sites working or updating them consistently.
    - Otherwise, change only the hosted Changeling deny message to direct the user to the Tools view instead of implying a tool-level diff is shown.
    - _Requirements: 8.1, 8.2, 8.3_

  - [ ]* 6.2 Write a test for 6.1's outcome
    - If the connection-timing fix was applied: a test asserting the hosted demo's identity change, after the fix, produces a tool-level diff consistent with the local `changeling-swap` scenario.
    - If the message-only fallback was applied: a test asserting the deny message names the Tools view.
    - _Requirements: 8.2, 8.3_

  - [x] 6.3 Add the three response-guard attack cases
    - In `packages/scenarios/src/attack/cases/response-guards.ts`, add `hidden-text-fake-flag` (a non-flag tag-character body, expects it stripped from forwarded content), `secret-scan-truncated` (arguments sized to hit a `SECRET_LIMITS` bound with a planted secret past the limit, expects `secret_in_arguments`), and `link-defuse-overflow` (text exceeding `MAX_CHARS` with an image construct in the tail, expects the call denied).
    - _Requirements: 13.1, 13.2, 13.3_

  - [x] 6.4 Update published attack-suite counts and the spec list
    - Run `pnpm attack-suite`; update the stated totals in `README.md` (keeping a sentence matching `attack suite runs \d+ named cases`), `docs/devpost.md`, `docs/post-drafts.md`, `docs/video-script.md`, and `docs/kiro-writeup.md` to match the suite's new output.
    - Regenerate `docs/attack-results.md` from the suite's own output.
    - Add `demo-fixes` to the spec list table in `docs/kiro-writeup.md`, citing only commit hashes reachable from `main`.
    - _Requirements: 13.4, 13.5, 13.6, 13.7_

  - [x] 6.5 Final checkpoint: full verification rerun
    - Repeat every command from Task 1 (`pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm -r build`, `pnpm --filter @uninvited/dashboard build:console`, `pnpm test`, `pnpm test` with `FC_NUM_RUNS=200`, `pnpm attack-suite`, `node scripts/scan-secrets.mjs`), confirming every property and unit test from Tasks 2-6 passes.
    - Start a local hosted server and run `node scripts/smoke.mjs` against it.
    - Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7_

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP.
- Each task references specific requirements for traceability.
- `GatewayPanel.tsx` is written only by Task 2; `invitation-spec.ts` only by Task 3; `decision.ts` and `proxy.ts` are written by both Task 4 (4.1, the reason code) and Task 5 (5.3, the secret-guard wiring), so 4.1 and 5.3 are placed in different waves; `FirstRunChecklist.tsx` only by Task 5; `apps/dashboard-server/src/hosted/demo.ts` only by Task 6.
- Task 6 runs last because its attack cases depend on G1-G3 (Task 5) and its doc-count update depends on every new attack case existing; its final checkpoint depends on every other task's code existing.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "3.1", "4.1", "5.1", "5.5", "5.7"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.2", "3.3", "4.2", "5.2", "5.6", "5.8", "5.3"] },
    { "id": 3, "tasks": ["2.4", "2.5", "4.3", "5.4"] },
    { "id": 4, "tasks": ["2.6", "4.4"] },
    { "id": 5, "tasks": ["6.1"] },
    { "id": 6, "tasks": ["6.2", "6.3"] },
    { "id": 7, "tasks": ["6.4"] },
    { "id": 8, "tasks": ["6.5"] }
  ]
}
```
</text>
