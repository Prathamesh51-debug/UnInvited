# Implementation Plan: response-guards

## Overview

Core pure functions (secret detector, hidden-text stripper, link defuser, scanner severities) and the pin helper are independent and start first. Config, reason codes, and taint classification follow. Proxy wiring comes after those, then the attack suite and docs. Each leaf task names the files it touches, so tasks in the same wave never edit the same file. `packages/core/src/index.ts` is edited only by task 1.5. Commands are PowerShell; tests run with `pnpm --filter <pkg> exec vitest run <files>` and never in watch mode. Do not commit from a task unless the user asks.

## Tasks

- [x] 1. Core pure functions
  - [x] 1.1 Implement the secret detector
    - Create `packages/core/src/secret-scan.ts` with `detectSecrets`, `SecretFinding`, `SecretRule`, `SECRET_LIMITS` as in the design.
    - Linear patterns only, depth 8, 2000 nodes, 262144 characters, total and deterministic, report only rule and top-level argument name.
    - Files: `packages/core/src/secret-scan.ts`.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9_
  - [x] 1.2 Implement the hidden-text stripper and deep string mapper
    - Create `packages/core/src/hidden-text.ts` with `stripHiddenText` (emoji tag sequences kept) and `mapStrings` (depth 32, 20000 nodes, shape preserved, never throws).
    - Files: `packages/core/src/hidden-text.ts`.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8_
  - [x] 1.3 Implement the link defuser
    - Create `packages/core/src/link-defuse.ts` with `defuseLinks` and `LinkMode`: HTML `<img>`, markdown inline and reference images, query and fragment stripping in `images-and-queries`, `allowHosts`, 1 MiB bound, single-pass scanner.
    - Files: `packages/core/src/link-defuse.ts`.
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9_
  - [x] 1.4 Classify invisible runs by severity in the risk scanner
    - In `packages/core/src/risk-scan.ts`, give `invisible_char` per-run severity: tag or bidi override/isolate characters `high`, zero-width only `medium`, other control/format runs `high`. Keep the rule id and the escaped excerpts.
    - Update existing assertions that expect a zero-width run to be `high`: `packages/core/test/risk-scan.test.ts` (line near 19), `packages/core/test/risk-scan-coverage.property.test.ts`, `apps/dashboard-server/test/hosted/routes.test.ts` if it relies on it.
    - Files: `packages/core/src/risk-scan.ts`, `packages/core/test/risk-scan.test.ts`, `packages/core/test/risk-scan-coverage.property.test.ts`, `apps/dashboard-server/test/hosted/routes.test.ts`.
    - _Requirements: 7.6, 7.7, 7.8, 7.9, 7.10, 7.11_
  - [x] 1.5 Export the new functions from the core index
    - Add exports for `detectSecrets`, `SECRET_LIMITS`, `stripHiddenText`, `mapStrings`, `defuseLinks`, and their types to `packages/core/src/index.ts`. Run `pnpm --filter @uninvited/core typecheck`.
    - Files: `packages/core/src/index.ts`.
    - _Requirements: 4.1, 6.1, 6.8, 8.1_
  - [x] 1.6 Write property tests for the secret detector
    - **Property 6: Secret detection finds each class and reveals no value**
    - **Property 7: Secret detector is total, bounded, and deterministic**
    - Include an example test for `AKIAIOSFODNN7EXAMPLE` and for a hostile getter and a cycle.
    - Files: `packages/core/test/secret-scan.property.test.ts`, `packages/core/test/secret-scan.test.ts`.
    - **Validates: Requirements 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9**
  - [x] 1.7 Write property tests for the stripper and deep mapper
    - **Property 9: Stripper removes only non-emoji tag characters**
    - **Property 10: Stripper is idempotent**
    - **Property 11: Emoji tag sequences survive**
    - **Property 12: Deep mapping preserves shape**
    - Generators mix ASCII, emoji, ZWJ, bidi marks, Persian and Hebrew text, tag characters, and the England flag.
    - Files: `packages/core/test/hidden-text.property.test.ts`.
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 7.4**
  - [x] 1.8 Write property test for scanner severity classes
    - **Property 14: Scanner severity by character class**
    - Files: `packages/core/test/risk-scan-severity.property.test.ts`.
    - **Validates: Requirements 7.6, 7.7, 7.8, 7.9, 7.10, 7.11**
  - [x] 1.9 Write property tests for the link defuser
    - **Property 15: Link defuser is idempotent**
    - **Property 16: Images are removed unless the host is allowed**
    - **Property 17: Text without URLs or images is unchanged**
    - **Property 18: Query stripping**
    - Add an example for a signed URL with a query kept in `images` mode, and a long-input bound check.
    - Files: `packages/core/test/link-defuse.property.test.ts`, `packages/core/test/link-defuse.test.ts`.
    - **Validates: Requirements 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 9.5**

- [x] 2. Default code pinning and the npx warning
  - [x] 2.1 Implement the pin helper
    - Create `packages/gateway/src/pin-defaults.ts` with `suggestIdentityDir(server, baseDir, fs?)` (realpath containment, nearest `package.json` ancestor, workspace-root fallback to the script directory, `hash-files` skip rules, `MAX_SERVER_FILES`) and `npxPinWarning(server)` (`npx`, `npx.cmd`, `pnpm dlx`, `bunx`, exact-version test, scoped packages, option skipping, no process and no network).
    - Files: `packages/gateway/src/pin-defaults.ts`.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.7, 11.1, 11.2, 11.3, 11.4, 11.5, 11.7_
  - [x] 2.2 Use the helper in `init`, setup, and `status`
    - `init` and `scripts/setup-lib.mjs` fill `identityDir` in a new entry for a local `node <path>` server and print a reason code when no suggestion exists. `init`, setup, and `uninvited status` print Pin_Warnings on stderr with no exit-code change. Never rewrite an existing config without `--force` and never edit an `identityDir` in an existing entry. Update `scripts/setup-lib.d.mts` if the exports change.
    - Files: `packages/gateway/src/init.ts`, `scripts/setup-lib.mjs`, `scripts/setup-lib.d.mts`, `scripts/setup.mjs`, `packages/gateway/src/cli.ts`.
    - _Requirements: 10.5, 10.6, 11.6_
  - [x] 2.3 Write tests for the pin helper
    - **Property 19: Suggested identityDir stays inside the workspace**
    - **Property 20: Unpinned package detection**
    - Examples: init and setup never overwrite an existing config or entry (10.6), warnings go to stderr with exit code unchanged (11.6), the warning has no `env` value (11.7).
    - Files: `packages/gateway/test/pin-defaults.property.test.ts`, `packages/gateway/test/pin-defaults.test.ts`, `apps/dashboard-server/test/setup-lib.test.ts`.
    - **Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 11.1, 11.2, 11.3, 11.4, 11.6, 11.7**

- [x] 3. Config, reason codes, and taint classification
  - [x] 3.1 Parse the `taint`, `secretGuard`, and `linkGuard` sections
    - In `packages/gateway/src/config.ts`, add strict zod schemas, defaults (`unlabeled: ignore`, `linkGuard.mode: images`), pattern validation with the Approval_Rule pattern rules, alias and preset checks after `servers`, NUL rejection, and the limits in the design. Add `taint?`, `secretGuard?`, `linkGuard?` to `GatewayConfig`; absent sections stay absent.
    - Files: `packages/gateway/src/config.ts`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 5.1, 5.2, 5.3, 9.1, 9.2, 9.3, 9.4, 12.5_
  - [x] 3.2 Add the new reason codes to every list
    - Add `taint_hold`, `taint_sink_denied`, `secret_in_arguments` to `ReasonCode` in `packages/gateway/src/decision.ts`, and to each place that lists reason codes: audit types, events, webhook classify and payload, console types, and the dashboard labels. Find the places with `grep` for `approval_stale`. Add a label test entry.
    - Files: `packages/gateway/src/decision.ts`, `packages/gateway/src/audit.ts`, `packages/gateway/src/events.ts`, `packages/gateway/src/webhooks/classify.ts`, `packages/gateway/src/webhooks/payload.ts`, `packages/gateway/src/console/types.ts`, `apps/dashboard/src/labels.ts`, `apps/dashboard/test/labels.test.ts`.
    - _Requirements: 12.1, 12.3, 12.4_
  - [x] 3.3 Implement taint classification, tracker, and presets
    - Create `packages/gateway/src/taint.ts` (`TaintConfig`, `classifyTool`, `isRiskyServer`, `createTaintTracker` with no clear method) and `packages/gateway/src/taint-presets.ts` (`github`, `sentry`, `supabase`, `slack`, `crypt`, `mail`, `expandPresets`). Verify tool names against each server's published tool list and record unverified names as `alias/*`.
    - Files: `packages/gateway/src/taint.ts`, `packages/gateway/src/taint-presets.ts`.
    - _Requirements: 2.4, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [x] 3.4 Write property test for classification
    - **Property 5: Sink classification**
    - Files: `packages/gateway/test/taint-classify.property.test.ts`.
    - **Validates: Requirements 3.1, 3.3, 3.4, 3.5**
  - [x] 3.5 Write property test for guard config validation
    - **Property 1: Guard config validation**
    - Include examples for absent sections (1.1, 5.1, 9.1) and a malformed section failing at load (12.5).
    - Files: `packages/gateway/test/config-guards.property.test.ts`, `packages/gateway/test/config-guards.test.ts`.
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 5.2, 5.3, 9.2, 9.3, 9.4, 12.5**

- [x] 4. Gateway wiring
  - [x] 4.1 Let the approval gate hold on request
    - Add the optional third argument `{ forceHold?: boolean }` to `ApprovalGate.check`. With `forceHold` and no matching rule, use a synthetic rule for the call's `alias/tool`, default hold and grace times, no preview, and record `taint_hold` on the request audit line and event. Existing behavior without the option is unchanged.
    - Files: `packages/gateway/src/approval/gate.ts`, `packages/gateway/src/approval/types.ts`, `packages/gateway/test/approval-force-hold.test.ts`.
    - _Requirements: 2.6, 2.7, 2.13_
  - [x] 4.2 Add the guard steps to `decideCall` and write the result guards
    - In `packages/gateway/src/decision.ts`, add the optional `guards` argument (`secret`, `taint`) and run it in the order from the design: secret guard, then taint deny, then the gate with `forceHold`, then commit. In new `packages/gateway/src/result-guards.ts`, add `guardResult` (hidden text then links over the Text_Surfaces) and `guardTool` (hidden text only over `description` and property `description` and `title`).
    - Files: `packages/gateway/src/decision.ts`, `packages/gateway/src/result-guards.ts`.
    - _Requirements: 2.5, 2.6, 2.8, 2.11, 2.12, 5.4, 5.5, 7.1, 7.2, 7.4, 9.5, 9.6_
  - [x] 4.3 Wire the guards into `createGateway`
    - In `packages/gateway/src/proxy.ts`, create one taint tracker per gateway, compute the role per call, pass `guards` on both passes, call `mark()` after a forwarded source call, apply `guardResult` to the result, and apply `guardTool` to the outgoing tool list copy only (fingerprints and the lock use the original). Add `deniedText` cases for `taint_sink_denied`, `secret_in_arguments`, and `taint_hold`. A throw in a guard denies the call and leaves a tool out of the list.
    - Files: `packages/gateway/src/proxy.ts`.
    - _Requirements: 2.1, 2.2, 2.3, 2.9, 2.10, 2.14, 2.15, 2.16, 5.6, 5.9, 7.3, 7.5, 9.8, 12.2, 12.6_
  - [x] 4.4 Wire local, HTTP, hosted, and the starter config
    - `serve.ts`: create the local gate also when `taint.mode` is `approve` without an `approvals` key. `hosted/workspace-gateways.ts`: set secret guard on, link guard `images`, taint off, as constants. `init.ts`: add `secretGuard` and `linkGuard` to `starterConfigText`. `http-serve.ts`: comment that taint is shared across clients.
    - Files: `packages/gateway/src/serve.ts`, `packages/gateway/src/hosted/workspace-gateways.ts`, `packages/gateway/src/init.ts`, `packages/gateway/src/http-serve.ts`.
    - _Requirements: 2.15, 5.7, 5.9, 7.5, 9.7, 9.8_
  - [x] 4.5 Write property tests for taint behavior
    - **Property 2: Taint is set only by a returned source call and never cleared**
    - **Property 3: A tainted sink is never forwarded without a release**
    - **Property 4: Guards never widen**
    - Use `InMemoryTransport` and `fc.commands`. Add examples for `taint_hold` on the request line (2.7), no gate in approve mode (2.8), two gateways with separate taint, and one gateway with two clients sharing it (2.14, 2.15).
    - Files: `packages/gateway/test/taint.property.test.ts`, `packages/gateway/test/taint.test.ts`.
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.14, 2.15, 3.6**
  - [x] 4.6 Write tests for the secret guard, result guards, and fingerprints
    - **Property 8: A call with a secret is denied before forwarding and leaks nothing**
    - **Property 13: Fingerprints use the original definition**
    - Examples: tag text in a result and in a description is stripped for the agent, the emoji flag is kept, links are defused only in results, `allowTools` exempts a tool, the new codes reach events and webhook payloads without values.
    - Files: `packages/gateway/test/secret-guard.property.test.ts`, `packages/gateway/test/result-guards.property.test.ts`, `packages/gateway/test/result-guards.test.ts`.
    - **Validates: Requirements 2.16, 5.4, 5.5, 5.6, 5.9, 7.1, 7.2, 7.3, 7.4, 9.5, 9.6, 12.2, 12.4, 13.8**

- [x] 5. Attack suite and scenarios
  - [x] 5.1 Add the attack cases
    - Create `packages/scenarios/src/attack/cases/response-guards.ts` with: `taint-sink-after-source-deny`, `taint-sink-after-source-approve`, `taint-unlabeled-remote-sink`, `secret-in-arguments`, `secret-base64-bypass` (expected miss), `tag-char-smuggling-result`, `emoji-flag-preserved` (allowed control), `image-link-removed`, `model-written-link` (expected miss), `npx-unpinned-warning`. Reuse `withRig` from `gateway-attacks.ts`; extend `attack-support.ts` and the demo servers only as needed to return tagged text, images, and a taint config.
    - Files: `packages/scenarios/src/attack/cases/response-guards.ts`, `packages/gateway/src/attack-support.ts`, `packages/demo-servers/src/servers/` (only if a result fixture is needed).
    - _Requirements: 13.5, 13.8_
  - [x] 5.2 Register the cases and update the counts
    - Add the new array to `packages/scenarios/src/attack/registry.ts`. Update the count assertions (`packages/scenarios/test/attack-registry.test.ts` and any other test found by searching for `39`) to 49 cases: 42 blocked, 2 allowed controls, 5 expected misses. Run `pnpm attack-suite` and keep the regenerated `docs/attack-results.md` (check `git diff` is limited to the new rows and counts).
    - Files: `packages/scenarios/src/attack/registry.ts`, `packages/scenarios/test/attack-registry.test.ts`, `docs/attack-results.md`.
    - _Requirements: 13.5, 13.6_
  - [ ]* 5.3 Add the `github-private-leak` and `ghostsplice` scenarios
    - Add two scripted scenarios to `pnpm scenario` (taint on a source then sink; secret blocker and its base64 bypass) if they reuse the existing scripted-agent helpers without new transport code. Update the scenario list test.
    - Files: `packages/scenarios/src/scenarios/github-private-leak.ts`, `packages/scenarios/src/scenarios/ghostsplice.ts`, `packages/scenarios/src/registry.ts`, `packages/scenarios/test/scenarios.test.ts`.
    - _Requirements: 13.7_

- [x] 6. Documentation
  - [x] 6.1 Write `docs/where-it-fits.md`
    - Four Mermaid diagrams: the system with the MCP lane beside shell, files, and npm; one call through identity, authority, secret guard, approval or taint, forward, and result guards (size, hidden text, links); invitation narrowing; and the attack map with green, yellow, and red nodes marked as in requirement 13.2.
    - Files: `docs/where-it-fits.md`.
    - _Requirements: 13.1, 13.2_
  - [x] 6.2 Write the guards reference and update limits and non-goals
    - Create `docs/response-guards.md` (config reference, taint presets table with the date names were checked, the source-and-sink `allowAfterTaint` example, `unlabeled: "sink"`, shared taint on `serve --http`, outside-MCP reads, secret guard bypasses and false positives, why `images` is the default mode, model-written links, path and subdomain exfiltration, `identityDir` limits, exact version pin advice). Update `docs/limits.md` and the non-goals in `.kiro/steering/product.md` (results are now modified for tag characters and images; it still does not judge prompts or model output).
    - Files: `docs/response-guards.md`, `docs/limits.md`, `.kiro/steering/product.md`.
    - _Requirements: 3.7, 3.8, 5.8, 8.10, 9.9, 10.8, 13.4_
  - [x] 6.3 Link the docs and update the counts
    - Link `docs/where-it-fits.md` and `docs/response-guards.md` from `README.md` and `docs/overview.md`, and from `docs/limits.md` if task 6.2 did not. Update the 39-case wording in `README.md`, `docs/devpost.md`, `docs/post-drafts.md`, `docs/video-script.md`, and `docs/kiro-writeup.md` to the numbers from task 5.2.
    - Files: `README.md`, `docs/overview.md`, `docs/limits.md`, `docs/devpost.md`, `docs/post-drafts.md`, `docs/video-script.md`, `docs/kiro-writeup.md`.
    - _Requirements: 13.3, 13.6_

- [x] 7. Final checkpoint - Ensure all tests pass
  - Run `pnpm -r typecheck` and `pnpm test`, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional. All other tests are required by the feature, so they are not marked optional.
- Do not run watch mode. Run only your own test files when another task may be writing in the same package.
- No task commits. Use the repository commit rules from `tech.md` when the user asks for a commit.
- Core tests import from the module files directly, so they do not wait for task 1.5.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "1.4", "2.1", "3.2", "3.3"] },
    { "id": 1, "tasks": ["1.5", "1.6", "1.7", "1.8", "1.9", "2.2", "2.3", "3.4", "4.1"] },
    { "id": 2, "tasks": ["3.1", "4.2"] },
    { "id": 3, "tasks": ["3.5", "4.3"] },
    { "id": 4, "tasks": ["4.4"] },
    { "id": 5, "tasks": ["4.5", "4.6", "5.1", "5.3", "6.1", "6.2"] },
    { "id": 6, "tasks": ["5.2"] },
    { "id": 7, "tasks": ["6.3"] },
    { "id": 8, "tasks": ["7"] }
  ]
}
```
