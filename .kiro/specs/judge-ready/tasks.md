# Implementation Plan: judge-ready

## Overview

Seven top-level tasks, one per scope slice, each touching a distinct subtree so they can run in parallel. TypeScript 7, ESM, erasable syntax, Node 24 built-ins only; no new dependencies. Tests never reach the internet. Import test functions from `vitest`, use `.js` suffixes in `packages/*`, tag properties `Property 1`-`Property 6` with `// Feature: judge-ready, Property n: <title>`, never pass `numRuns`. No task is marked optional: every property test is a required part of its task.

## Tasks

- [x] 1. In-band narrowing tool
  - [x] 1.1 Implement `handleNarrow` and reserved-tool wiring
    - `packages/gateway/src/reserved-narrow.ts`: `NARROW_TOOL`, `NarrowRequest`, `NarrowDeps`, `NarrowResult`, `handleNarrow` per the design, reusing `invitation-spec.ts`'s `parseArgConstraints`/`parseWindow`/`parseMaxCalls`/`parseExpires` and `authority.narrow`/`authority.serialize`/`authority.parse`.
    - `packages/gateway/src/proxy.ts`: in `handleCall`, check `name === NARROW_TOOL` before `splitName` resolution and call `handleNarrow`; in `handleList`, add the synthetic `uninvited__narrow` entry whenever `config.authority !== 'off'`.
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 1.6, 1.7_
  - [x] 1.2 Property test: narrowing never widens
    - **Property 1: In-band narrowing never widens**
    - **Validates: Requirements 1.2, 1.3**
    - `packages/gateway/test/reserved-narrow.property.test.ts`: generate parent invitations and `NarrowRequest`s with fast-check; assert that for any `AuthzRequest`, child ALLOW implies parent ALLOW.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/reserved-narrow.property.test.ts`
  - [x] 1.3 Property test: narrowing requires a valid invitation
    - **Property 2: In-band narrowing requires a valid invitation**
    - **Validates: Requirements 1.4**
    - `packages/gateway/test/reserved-narrow-token.property.test.ts`: generate absent, empty, oversized, and unparseable token values with fast-check; assert `handleNarrow` returns `{ ok: false }` and never calls `authority.narrow` or `authority.serialize`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/reserved-narrow-token.property.test.ts`
  - [x] 1.4 Write unit tests for wiring and auditing
    - Examples: `uninvited__narrow` appears in `tools/list` only when authority is on; a call is never forwarded to any upstream; an upstream tool literally named `uninvited__narrow` is never listed or called in its place; the emitted event and audit line for a narrow call carry no invitation text; a budgeted parent charges its counter on a narrow call.
    - _Requirements: 1.1, 1.5, 1.6, 1.7_

- [x] 2. Tool-description risk scanner
  - [x] 2.1 Implement `scanTool` and its rules
    - `packages/core/src/risk-scan.ts`: `RiskSeverity`, `RiskRuleId`, `RiskFinding`, `ScanResult`, `scanTool`, `scanString`, `walkJson` (depth-capped at 50) per the design, including the escaped-excerpt builder.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_
  - [x] 2.2 Property test: scanner never throws
    - **Property 3: The scanner never throws and always terminates**
    - **Validates: Requirements 2.6**
    - `packages/core/test/risk-scan-total.property.test.ts`: generate `ToolDefinition`s with arbitrary strings (lone surrogates, NUL, deeply nested `inputSchema`) with fast-check; assert `scanTool` always returns without throwing.
    - Proof: `pnpm --filter @uninvited/core exec vitest run test/risk-scan-total.property.test.ts`
  - [x] 2.3 Property test: every injected marker is found
    - **Property 4: Every injected marker is found**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**
    - `packages/core/test/risk-scan-coverage.property.test.ts`: generate tool definitions with a canonical marker per rule inserted at a random field path with fast-check; assert `scanTool` reports a finding at that path with the matching rule.
    - Proof: `pnpm --filter @uninvited/core exec vitest run test/risk-scan-coverage.property.test.ts`
  - [x] 2.4 Property test: excerpts are always safe
    - **Property 5: Excerpts never contain raw control characters**
    - **Validates: Requirements 2.1, 2.7**
    - `packages/core/test/risk-scan-excerpt.property.test.ts`: generate strings containing zero-width, bidi control, and Unicode tag characters with fast-check; assert every produced excerpt is ≤80 characters and has no raw occurrence of those characters.
    - Proof: `pnpm --filter @uninvited/core exec vitest run test/risk-scan-excerpt.property.test.ts`
  - [x] 2.5 Wire the scanner into `cli.ts` and the console
    - `packages/gateway/src/cli.ts`: call `scanTool` in `approve` and `diff --ci` before the existing identity/fingerprint evaluation; add `--accept-risk`; add a findings section to `diff --ci`'s markdown without changing its exit code.
    - `packages/gateway/src/console/types.ts`: add `risk_not_accepted` to `ErrorCode`; add `risk?` to `ToolView`; add `acceptRisk?: boolean` to the approval request shape.
    - `packages/gateway/src/console/local/tools.ts`: populate `risk` in `view()`; `approveTool` throws `ConsoleError('risk_not_accepted', 409)` on an unaccepted high-severity finding.
    - _Requirements: 2.8, 2.9, 2.10_
  - [x] 2.6 Write unit tests for CLI and console wiring
    - Examples: `approve` refuses a high-severity tool without `--accept-risk` and succeeds with it; `diff --ci`'s exit code is unchanged by a scan finding alone; the console's `approveTool` throws `risk_not_accepted` without `acceptRisk` and succeeds with it.
    - _Requirements: 2.8, 2.9, 2.10_

- [x] 3. Attack suite
  - [x] 3.1 Define attack-suite types and runner
    - `packages/scenarios/src/attack/types.ts`: `AttackCategory`, `AttackExpectation`, `AttackCase`, `AttackOutcome`, `AttackRunContext`, `AttackReport`.
    - `packages/scenarios/src/attack/runner.ts`: `runAttackSuite` (unique-id check at build time, sequential execution, deterministic `rows`) and `formatAttackReport` (exact markdown table).
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.7_
  - [x] 3.2 Author the identity, authority/narrowing, and session attack cases
    - `packages/scenarios/src/attack/cases/identity.ts`, `authority.ts`, `session.ts`: rug-pull description/schema/server-identity change, poisoned-description-still-blocked, path traversal, wrong tool, widened narrowing attempt, token replay, revoked token, expired token — each citing its public source class in a comment.
    - _Requirements: 3.1, 3.2, 3.8_
  - [x] 3.3 Author the budget, workspace, SSRF, webhook, injection, and malformed-input attack cases
    - `packages/scenarios/src/attack/cases/budget.ts`, `workspace.ts`, `ssrf.ts`, `webhook.ts`, `injection.ts`, `malformed-input.ts`: budget bypass via fresh child tokens, approval replay, cross-workspace decision, reserved-range/rebinding/redirect URLs, webhook SSRF, Datalog injection, oversized/NUL inputs — each citing its public source class.
    - _Requirements: 3.1, 3.2, 3.8_
  - [x] 3.4 Author the expected-miss cases and the case registry
    - `packages/scenarios/src/attack/cases/expected-miss.ts`: the allowed-read-can-leak, shell-bypasses-write-guard, and scanner-override cases (`expectation: 'allowed'`).
    - `packages/scenarios/src/attack/registry.ts`: the full ~30-case list reaching the categories in Requirement 3.1.
    - _Requirements: 3.5_
  - [x] 3.5 Property test: attack suite determinism
    - **Property 6: Attack suite results are deterministic**
    - **Validates: Requirements 3.6**
    - `packages/scenarios/test/attack-determinism.property.test.ts`: run `runAttackSuite` twice against the same registered case list with fast-check varying case subsets; assert identical `rows` across both runs.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/attack-determinism.property.test.ts`
  - [x] 3.6 Build the CLI entry and wire CI
    - `packages/scenarios/bin/attack-suite.mjs` and `src/attack/cli.ts`: run the suite, write `docs/attack-results.md`, append to `$GITHUB_STEP_SUMMARY` when set, exit non-zero on any mismatch.
    - Root `package.json`: add the `attack-suite` script.
    - `.github/workflows/ci.yml`: add the `pnpm attack-suite` step to the `test` job after `pnpm test`.
    - _Requirements: 3.7, 3.9_
  - [x] 3.7 Write unit tests for the runner and report formatting
    - Examples: a duplicate case id throws at build time; `allMatched` is false when any row mismatches; `formatAttackReport`'s markdown contains every case id, category, and check.
    - _Requirements: 3.3, 3.4, 3.7_

- [x] 4. Real upstream recipe
  - [x] 4.1 Build the filesystem-like stdio fixture
    - `packages/demo-servers/src/filesystem-like-stdio.ts` and a matching `bin/filesystem-like-stdio.mjs` entry: `read_file`, `list_directory`, `write_file` tools with realistic names, descriptions, and `inputSchema`s, built from the existing `McpServer`/`registerTool`/`StdioServerTransport` usage already in this package.
    - _Requirements: 4.2, 4.4_
  - [x] 4.2 Write an integration test against the fixture
    - `packages/demo-servers/test/filesystem-like-stdio.test.ts`: start the fixture over stdio, connect a gateway, approve its identity and tools, call each tool once, and assert the identity/fingerprint checks evaluate its realistic schema correctly; no network access.
    - _Requirements: 4.3_
  - [x] 4.3 Write the real-upstream documentation
    - `docs/real-upstream.md`: the exact `npx -y @modelcontextprotocol/server-filesystem <dir>` config entry, the network-dependency note, the in-repo fixture command, and the `uninvited.config.json` shape for either.
    - `docs/kiro-demo.md`: add a short "Try a real upstream" step linking to the new doc.
    - _Requirements: 4.1_

- [x] 5. One-command setup script
  - [x] 5.1 Implement `setup-lib.mjs`
    - `scripts/setup-lib.mjs`: `checkNodeVersion`, `setup(opts)` per the design, with an injectable `runner` and `node:fs`-based idempotence checks; owner-only permission tightening for the minted demo invitation file, following `keystore.ts`'s pattern.
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8_
  - [x] 5.2 Build the `scripts/setup.mjs` entry point
    - `scripts/setup.mjs`: parses CLI arguments (`--config`, `--key-dir`), wires the real child-process runner, calls `setup-lib.mjs`'s `setup`, and sets `process.exitCode` per the design's exit-code table.
    - _Requirements: 5.1, 5.2, 5.6_
  - [x] 5.3 Write unit tests for argument handling and idempotence
    - `scripts/test/setup-lib.test.mjs` (or the package's existing test convention for `scripts/`): a fake `runner` records every spawned command and its arguments; examples cover a below-minimum Node version, a failing install, a failing build, a first run creating the config, a second run against the same path skipping `init` while still re-approving and re-inviting, and a file-system error during the owner-only write.
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8_

- [x] 6. Console first-run guidance and quarantine visibility
  - [x] 6.1 Build the first-run checklist and the "More" disclosure
    - `apps/dashboard/src/console/FirstRunChecklist.tsx` (new): five-step checklist reflecting `ConsoleBackend` state, with `localStorage`-backed dismissal.
    - `apps/dashboard/src/console/ConsoleApp.tsx`: split `VIEWS` into `PRIMARY_VIEWS` and `MORE_VIEWS`, render the latter inside a `<details><summary>More</summary>` wrapper, and render `FirstRunChecklist` above the active view.
    - _Requirements: 6.1, 6.2, 6.3_
  - [x] 6.2 Build the quarantine stamp and wire it into Tools and Live
    - `apps/dashboard/src/console/QuarantineStamp.tsx` (new): the stamped-card component.
    - `apps/dashboard/src/console/ToolsView.tsx`: render it where `t.state === 'changed' || t.state === 'quarantined'` already branches.
    - `apps/dashboard/src/console/LiveView.tsx`: render it for a live event with `kind === 'tool_quarantined'` or `kind === 'call_denied'` with `reason === 'identity_mismatch'`.
    - _Requirements: 6.4, 6.5_
  - [x] 6.3 Hide the tracker link when its server list is empty
    - `apps/dashboard/src/console/hosted/hostedApi.ts` and `Landing.tsx`: read the existing tracker-presence flag from the hosted info response and omit the tracker link when it is false.
    - `apps/dashboard-server/src/hosted/routes.ts` (or wherever the hosted info response is built): add the boolean flag derived from `opts.tracker`'s presence.
    - _Requirements: 6.6_
  - [x] 6.4 Write unit tests for the checklist, disclosure, stamp, and tracker link
    - Examples: the checklist hides once every step is complete; dismissal persists across a re-render; the "More" items remain reachable by keyboard; the stamp renders for both quarantined-tool and identity-mismatch-denial cases; the tracker link is absent when the flag is false and present when true.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_
  - [x] 6.5 Extend accessibility tests for the new components
    - Extend `apps/dashboard/test/console-axe.ts`-based tests to cover `FirstRunChecklist`, the "More" disclosure, and `QuarantineStamp` at 375px and 1280px widths with zero violations.
    - _Requirements: 6.7_

- [x] 7. Documentation and positioning rewrite
  - [x] 7.1 Split the README into one screen plus moved doc files
    - `README.md`: rewrite to pitch, attack-table summary with a link to `docs/attack-results.md`, three try-it commands, the live URL, and links to the moved files.
    - `docs/try-it.md`, `docs/console.md`, `docs/human-approval.md`, `docs/hosted-mode.md`, `docs/change-watch.md`, `docs/non-goals.md` (new): the corresponding current README sections, moved verbatim.
    - _Requirements: 7.1, 7.2_
  - [x] 7.2 Update documentation tests for the moved sections
    - `packages/gateway/test/docs.test.ts` and `apps/dashboard-server/test/submission-docs.test.ts`: update file paths and assertions to the new locations, preserving every string they currently check.
    - _Requirements: 7.2_
  - [x] 7.3 Rewrite `product.md`'s positioning section
    - `.kiro/steering/product.md`: replace the Gateway survey table and its differs-paragraph with the Honest positioning section (AIP, AgentCap, the MCP roadmap note) and the Frankenstein parts section.
    - _Requirements: 7.3, 7.4_
  - [x] 7.4 Rewrite the video script
    - `docs/video-script.md`: the single cold-open-to-try-it story under 2:50, with exact pre-recording commands.
    - _Requirements: 7.5_
  - [x] 7.5 Refresh the writeup, post drafts, and the new Devpost draft
    - `docs/kiro-writeup.md`: verify each cited bug against its named commit or journal entry before writing it, and state the actual, checked fact about the commit history from `pre-public-audit.md`.
    - `docs/post-drafts.md`: refresh to match the new README/attack-suite framing.
    - `docs/devpost.md` (new): Devpost form sections with `TODO(author)` placeholders.
    - _Requirements: 7.6, 7.7, 7.8, 7.9_

## Notes

- Sub-agents never commit. The orchestrator makes at most 2 commits per top-level task.
- No journal files are written for this spec.
- Tasks marked `*` do not appear in this plan: every sub-task listed is required, including every property and unit test.
- Each task references specific requirements for traceability; checkpoints were omitted because each top-level task is independently testable and short enough to verify on its own.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1", "4.1", "5.1", "6.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "2.3", "2.4", "3.2", "3.3", "4.2", "5.2", "6.2"] },
    { "id": 2, "tasks": ["1.4", "2.5", "3.4", "4.3", "5.3", "6.3"] },
    { "id": 3, "tasks": ["2.6", "3.5", "6.4"] },
    { "id": 4, "tasks": ["3.6", "6.5"] },
    { "id": 5, "tasks": ["3.7"] },
    { "id": 6, "tasks": ["7.1"] },
    { "id": 7, "tasks": ["7.2", "7.3", "7.4"] },
    { "id": 8, "tasks": ["7.5"] }
  ]
}
```
