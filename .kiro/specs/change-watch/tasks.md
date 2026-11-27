# Implementation Plan: change-watch

## Overview

Three largely independent slices share only pre-existing primitives (the `GatewayEvents` bus, `createHostedPolicy`/`createHostedConnector`, `hosted/crypto.ts`'s `seal`/`open`, `pins.ts`/`lockfile.ts`, and the SQLite/memory store shape). Waves are organized so webhooks (Part 1), the CI action (Part 2), and the tracker (Part 3) proceed in parallel wherever they touch different files; only truly shared files (`console/routes.ts`, `console/types.ts`, `app.ts`, `sqlite-store.ts`/`memory-store.ts`) create ordering within a wave. No task is marked optional: every property test is a required part of its task. TypeScript 7, ESM, erasable syntax, Node 24 built-ins only; no new npm dependencies. Tests run on `127.0.0.1` with stub DNS/fetch seams, never the internet. Import test functions from `vitest`, use `.js` suffixes in `packages/*`, tag properties `Property 1`–`Property 5` with `// Feature: change-watch, Property n: <title>`, never pass `numRuns`.

## Tasks

- [x] 1. Webhook core types, classification, and signing
  - [x] 1.1 Define shared webhook types
    - `packages/gateway/src/webhooks/types.ts`: `WebhookEventType`, `WebhookFormat`, `WebhookDefinition`, `WebhookPayload` as in the design, plus `CreatedWebhook` (definition plus one-time secret) and `WebhookView` (definition without the secret).
    - _Requirements: 1.1_
  - [x] 1.2 Implement event classification
    - `packages/gateway/src/webhooks/classify.ts`: `classifyEvent(e: GatewayEvent): Set<WebhookEventType>` per the design's mapping table.
    - _Requirements: 1.2_
  - [x] 1.3 Write unit tests for classification
    - Table-driven unit test covering every `(kind, reason)` combination in `GatewayEventKind`/`ReasonCode` that participates in the mapping, asserting the exact resulting set.
    - _Requirements: 1.2_
  - [x] 1.4 Implement signing and verification
    - `packages/gateway/src/webhooks/sign.ts`: `signPayload(secret, bodyBytes, timestamp)` and `verifySignature(secret, bodyBytes, timestamp, header, nowSeconds, windowSeconds)` using `node:crypto` `createHmac`/`timingSafeEqual`, matching `hosted/crypto.ts`'s existing constant-time style.
    - _Requirements: 1.3_
  - [x] 1.5 Property test: signature verification
    - **Property 1: Signature verification accepts only the exact signed payload within the window**
    - **Validates: Requirements 1.1, 1.2, 1.3** (signing/verification half; 1.1/1.2 covered by other tasks' tests)
    - `packages/gateway/test/webhooks/sign.property.test.ts`: generate secrets, bodies, and timestamps with fast-check; assert `verifySignature` accepts the matching signature inside the window and rejects any single-byte change to body, timestamp, or secret, and rejects any timestamp outside the window even with a correct signature.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/webhooks/sign.property.test.ts`

- [x] 2. Webhook payload builders and serializers
  - [x] 2.1 Implement generic, Slack, and Discord payload builders
    - `packages/gateway/src/webhooks/payload.ts`: `buildPayload(def, event, type, deliveryId): WebhookPayload` (generic) and `serializeForFormat(format, payload): unknown` producing the flat JSON, Slack (`{text, blocks}`), and Discord (`{content, embeds}`) shapes from the same `WebhookPayload` fields only.
    - _Requirements: 1.6, 1.7_
  - [x] 2.2 Property test: payloads never carry secret-shaped data
    - **Property 3: Webhook payloads never carry secret-shaped data**
    - **Validates: Requirements 1.6, 1.7**
    - `packages/gateway/test/webhooks/payload.property.test.ts`: generate `GatewayEvent`s and inject known-sensitive marker strings into surrounding call context (never into the event itself, since `GatewayEvent` cannot carry them); assert the serialized bytes of all three formats equal exactly the permitted field set and never contain any marker string, a header value, or token text.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/webhooks/payload.property.test.ts`
  - [x] 2.3 Write unit tests for payload shape
    - One example per format (generic, Slack, Discord) for one representative event of each `WebhookEventType`.
    - _Requirements: 1.6, 1.7_

- [x] 3. Webhook dispatcher: queue, retries, SSRF-safe delivery
  - [x] 3.1 Implement the bounded dispatcher
    - `packages/gateway/src/webhooks/dispatcher.ts`: `createWebhookDispatcher(deps)` with per-webhook bounded FIFO queue (default 50), exponential backoff with jitter (default 5 attempts), per-attempt timeout (default 5000 ms) via `AbortController` matching `policedFetch`'s pattern, and `disabledAtMs` marking after repeated full exhaustion.
    - `enqueue` never throws and never blocks; a full queue drops the oldest pending item.
    - _Requirements: 1.4, 1.5, 1.11_
  - [x] 3.2 Property test: delivery never targets an SSRF-rejected address
    - **Property 2: Webhook delivery never targets an SSRF-rejected address**
    - **Validates: Requirements 1.9, 1.10**
    - `packages/gateway/test/webhooks/dispatcher.property.test.ts`: generate webhook URLs and stub resolver answers across reserved and allowed address ranges using the existing `classifyAddress`/`testOnlyAllowAddress` seams; assert the dispatcher's underlying connector call is never issued for a rejected address, and that no webhook or secret is created when a creation-time URL check rejects the URL.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/webhooks/dispatcher.property.test.ts`
  - [x] 3.3 Write unit tests for queue and retry bounds
    - Examples: a full queue drops the oldest pending delivery; a server that always times out exhausts retries without retrying indefinitely and reaches `disabledAtMs` after repeated full exhaustion; a server that fails twice then succeeds is delivered once.
    - _Requirements: 1.4, 1.5, 1.11_

- [x] 4. Local webhook storage and CLI/console wiring
  - [x] 4.1 Local webhook storage
    - `packages/gateway/src/webhooks/local-store.ts`: reads/writes `<baseDir>/.uninvited/webhooks.json` with an atomic rename wrapper reusing `writeLockAtomic`'s temp-file-then-rename logic (extract a small generic `writeJsonAtomic` helper from `lockfile.ts`'s `writeLockAtomic` rather than duplicating it, and have `writeLockAtomic` call it, preserving its existing behavior and tests), with owner-only file permissions for the secret the same way the root key directory is tightened.
    - _Requirements: 1.1, 1.8 (local analog), 1.9_
  - [x] 4.2 Wire `ConsoleBackend.{listWebhooks, createWebhook, removeWebhook}` into `LocalBackend`
    - `packages/gateway/src/console/local/local-backend.ts` (and a new `console/local/webhooks.ts` port, following the `ConfigPort`/`LockPort` pattern): validates the URL with `defaultUpstreamPolicy()` before generating a secret, enqueues nothing itself (dispatcher wiring is task 6), stores via 4.1.
    - `packages/gateway/src/console/types.ts`: add `WebhookView`, `CreateWebhook`, `CreatedWebhook` to the exported types; add the three methods to `ConsoleBackend`.
    - _Requirements: 1.1, 1.9_
  - [x] 4.3 Console routes for webhooks
    - `packages/gateway/src/console/routes.ts`: add `GET /api/webhooks`, `POST /api/webhooks`, `DELETE /api/webhooks/:id`, following the existing `obj(c.body)`/`json(...)`/`ConsoleError` pattern.
    - _Requirements: 1.1, 1.9_
  - [x] 4.4 Write unit tests for local storage and routes
    - Examples: create then list omits the secret; create with a rejected URL creates nothing; remove then list no longer shows it; atomic write survives a simulated rename failure (reusing the existing `writeLockAtomic` retry test pattern).
    - _Requirements: 1.1, 1.9_

- [x] 5. Hosted webhook storage
  - [x] 5.1 Store interface and in-memory implementation
    - `packages/gateway/src/hosted/store.ts`: add a `webhooks` member to `WorkspaceData` as in the design.
    - `packages/gateway/src/hosted/memory-store.ts`: add the matching Map-based implementation with the `WS_MAX_WEBHOOKS` quota surfaced for the backend to check.
    - _Requirements: 1.1, 1.8, 1.9_
  - [x] 5.2 SQLite implementation
    - `packages/gateway/src/hosted/sqlite-store.ts`: add the `webhooks` table (`workspace_id, id, url, format, subscribed_types, secret_sealed, created_at_ms, disabled_at_ms`, primary key `(workspace_id, id)`), following the existing `registry` table's migration and query shape.
    - _Requirements: 1.1, 1.8, 1.9_
  - [x] 5.3 Write shared store contract tests
    - Extend `test/hosted/store-contract.ts` with webhook create/list/remove/quota cases run against both the memory and SQLite store.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/sqlite-store.test.ts test/hosted/memory-store.test.ts`
    - _Requirements: 1.1, 1.8, 1.9_

- [x] 6. Hosted webhook backend, dispatcher wiring, and console UI
  - [x] 6.1 Wire hosted `ConsoleBackend` webhook methods
    - `packages/gateway/src/hosted/backend.ts`: implement `listWebhooks`/`createWebhook`/`removeWebhook` using `createHostedPolicy()` for URL validation and `seal`/`open` from `hosted/crypto.ts` for the secret (`purpose: 'webhook'`), enforcing `WS_MAX_WEBHOOKS`.
    - _Requirements: 1.8, 1.9_
  - [x] 6.2 Attach dispatchers to gateway event buses
    - `packages/gateway/src/webhooks/attach.ts`: `attachWebhooks(events: GatewayEvents, listWebhooks: () => Promise<WebhookDefinition[]>, dispatcher: WebhookDispatcher): () => void`, subscribing to the bus and calling `classifyEvent` + `enqueue` per matched type; local `serve`/`serve --http` startup (`serve.ts`/`http-serve.ts`) calls this once with the local dispatcher and local webhook list; `workspace-gateways.ts` calls it once per workspace gateway build with the hosted dispatcher (using the per-workspace `createHostedConnector`-backed fetch) and that workspace's webhook list.
    - _Requirements: 1.2, 1.10_
  - [x] 6.3 React console: webhooks view
    - `apps/dashboard/src/console/WebhooksView.tsx` (modeled on `InvitationsView.tsx`): list, create (showing the secret once in a dialog), delete; `ConsoleApp.tsx` adds a "Webhooks" tab.
    - _Requirements: 1.1_
  - [x] 6.4 Write integration test for end-to-end delivery
    - `packages/gateway/test/webhooks/delivery.integration.test.ts`: a local gateway emits a real `tool_quarantined` event over an in-memory `GatewayEvents`; the dispatcher delivers to a `node:http` server bound to `127.0.0.1`; assert the received signature verifies with `verifySignature` and the body matches the expected payload shape.
    - _Requirements: 1.2, 1.3, 1.6_
  - [x] 6.5 Write unit tests for hosted backend and console view
    - Examples: creating a hosted webhook with a disallowed URL (loopback, private) is rejected before sealing; the console view never renders the secret after the creation dialog closes.
    - _Requirements: 1.8, 1.9_

- [x] 7. Checkpoint: webhooks slice
  - Ensure all tests pass, ask the user if questions arise: run `pnpm --filter @uninvited/gateway test`, `pnpm --filter @uninvited/dashboard test`, and `pnpm -r typecheck`.

- [x] 8. `diff --ci` CLI mode
  - [x] 8.1 Implement `runDiffCi` and markdown rendering
    - `packages/gateway/src/cli.ts`: add the `--ci` flag to `diff`'s argument parsing; implement `runDiffCi(config, lock, connector)` per the design's algorithm, reusing `evaluateIdentity`, `evaluateTool`, `fetchTools`, and `diffTools` exactly as `diff`/`status` already do; implement `renderServerSection`/`renderUnavailable`/`renderMarkdown` producing the markdown tables described in the design.
    - On completion, write the markdown to stdout, and when `process.env.GITHUB_STEP_SUMMARY` is a non-empty string, append the same markdown to that path with `fs.appendFile`.
    - _Requirements: 2.1, 2.5, 2.6_
  - [x] 8.2 Property test: `diff --ci` exit code correctness
    - **Property 4: `diff --ci` exits non-zero if and only if the live tool set differs from the lockfile**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4**
    - `packages/gateway/test/cli-diff-ci.property.test.ts`: generate random lockfiles and live tool-definition sets (added, removed, changed via `diffTools`-detectable field edits, unapproved identity, and unreachable-server variations) with fast-check; assert `runDiffCi`'s exit code is 1 if and only if at least one server has any of those conditions, and 0 otherwise.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/cli-diff-ci.property.test.ts`
  - [x] 8.3 Write unit tests for markdown rendering and `GITHUB_STEP_SUMMARY`
    - Examples: one representative added/changed/removed case renders the expected markdown table rows; `GITHUB_STEP_SUMMARY` set to a temp file path receives an appended summary; unset performs no file write; multi-server config fixture confirms every server is iterated.
    - _Requirements: 2.1, 2.5, 2.6_

- [x] 9. Composite GitHub Action
  - [x] 9.1 Author `action/action.yml` and `action/README.md`
    - `action/action.yml`: composite action with `config-path` and `working-directory` inputs, steps `pnpm install --frozen-lockfile` and `node packages/gateway/bin/uninvited.mjs diff --ci --config ${{ inputs.config-path }}`, both with `working-directory: ${{ inputs.working-directory }}`.
    - `action/README.md`: documents `permissions: contents: read`, passing upstream header secrets via the workflow's `env:` block (`env:NAME` references, per `resolveHeaders`), the precondition that CI must be able to reach or start configured servers, and an example workflow pinning `actions/checkout` by commit SHA with a trailing version-tag comment, matching `.github/workflows/ci.yml`'s existing pinning style.
    - _Requirements: 2.7_
  - [x] 9.2 Write a static shape test for `action.yml`
    - `packages/gateway/test/action-shape.test.ts` (or a repo-root test under `scripts/` test conventions): parse `action/action.yml` and assert `runs.using === 'composite'`, the expected inputs exist, and no step's `uses:` value (if any exist) references a tag instead of a commit SHA.
    - _Requirements: 2.7_

- [x] 10. Checkpoint: CI slice
  - Ensure all tests pass, ask the user if questions arise: run `pnpm --filter @uninvited/gateway test` and `pnpm -r typecheck`.

- [x] 11. Tracker configuration and storage
  - [x] 11.1 Tracker config loader
    - `apps/dashboard-server/src/tracker/config.ts`: `loadTrackerConfig(env)` parsing `TRACKER_SERVERS` (JSON array of `{alias, url}`) and `TRACKER_INTERVAL_MS`, validating each URL with `createHostedPolicy().parseUrl` at load time (a bad entry throws a `ConfigError` naming `TRACKER_SERVERS`, failing startup the same way a bad `UNINVITED_MASTER_KEY` does), `enabled` true only when the list is non-empty.
    - _Requirements: 3.1, 3.2, 3.7_
  - [x] 11.2 Tracker history store
    - Add `tracker_history` table(s) to the same SQLite file hosted mode opens (new file `packages/gateway/src/hosted/tracker-store.ts` or colocated with `sqlite-store.ts`, operator-level and not `workspace_id`-scoped per the design's A8): `appendHistory`, `lastSnapshot`, `trimHistory` (trim-on-write to `MAX_HISTORY_ROWS_PER_SERVER`, default 200, in the same transaction as the insert), plus an in-memory implementation for tests.
    - _Requirements: 3.3, 3.4, 3.5, 3.6_
  - [x] 11.3 Write unit tests for config loading and store trimming
    - Examples: one rejected `TRACKER_SERVERS` shape per validation rule; empty list yields `enabled: false`; appending beyond the row cap removes the oldest row first.
    - _Requirements: 3.1, 3.2, 3.6_

- [x] 12. Tracker polling logic
  - [x] 12.1 Implement `pollOnce` and field-diff computation
    - `apps/dashboard-server/src/tracker/scheduler.ts`: `pollOnce(servers, store, connector)` per the design's algorithm, using `listAllTools` and `fingerprintTool`/`diffTools` from `@uninvited/core`/`upstream.ts`; on an unreachable server, append an `unreachable` row carrying only a reason code, never raw error text.
    - A simple in-flight guard (module-level boolean or counter) prevents a second `pollOnce` from starting while one is in progress, mirroring `activeRuns` in `dashboard-server/app.ts`.
    - _Requirements: 3.3, 3.4, 3.5, 3.7_
  - [x] 12.2 Property test: tracker history correctness and bounded storage
    - **Property 5: Tracker history records a change if and only if the fingerprint set differs from the last stored snapshot, and history stays bounded**
    - **Validates: Requirements 3.3, 3.4, 3.5, 3.6**
    - `apps/dashboard-server/test/tracker/history.property.test.ts`: generate sequences of poll results (including repeats and interleaved unreachable polls) with fast-check against a fake store and fake connector; assert a `change` row is appended on poll *n* if and only if poll *n*'s snapshot differs from the most recently *stored* snapshot (not merely the prior poll), that an unreachable poll never updates the stored snapshot, and that the stored row count never exceeds the configured cap across any sequence length.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/tracker/history.property.test.ts`
  - [x] 12.3 Wire the scheduler into hosted-mode startup
    - `apps/dashboard-server/src/main.ts`: when `config.tracker.enabled`, start a `setInterval` calling `pollOnce` at `config.tracker.intervalMs`, using the hosted connector from the existing hosted runtime; stop the interval on shutdown alongside the existing `workspace-gateways` sweep timer.
    - _Requirements: 3.1, 3.7_
  - [x] 12.4 Write integration tests for the scheduler against stub servers
    - `apps/dashboard-server/test/tracker/scheduler.integration.test.ts`: a `node:http` stub server bound to `127.0.0.1` with a stub DNS resolver, three scenarios (one change, one no-change, one unreachable), asserting the expected history rows and that the in-flight guard prevents overlap when `pollOnce` is invoked twice concurrently in the test.
    - _Requirements: 3.3, 3.4, 3.5, 3.7_

- [x] 13. Tracker page and feed routes
  - [x] 13.1 Implement `/tracker` and `/tracker.rss`
    - `apps/dashboard-server/src/tracker/routes.ts`: `renderTrackerPage(servers, historyByAlias)` producing server-rendered HTML (no React) listing each server's reverse-chronological history with field-level diffs rendered the same `~ field: before -> after` way `cli.ts`'s `changeLines` does; `renderTrackerRss(historyRows)` producing hand-built, escaped RSS 2.0 XML, newest first, capped at the stored row count.
    - Both routes render a stated empty-state (list ships empty; per-entry unauthenticated `tools/list` support is unverified) when the tracker is disabled, never a 500.
    - _Requirements: 3.2, 3.8, 3.9, 3.10_
  - [x] 13.2 Mount the routes
    - `apps/dashboard-server/src/app.ts`: add `GET /tracker` and `GET /tracker.rss` to the route table, unauthenticated, mounted only when `config.tracker.enabled`; when disabled, both still respond (empty-state page, empty valid RSS) rather than 404.
    - _Requirements: 3.2, 3.8, 3.9_
  - [x] 13.3 Write unit tests for page and feed rendering
    - Examples: zero servers; one server with one `change` row (added/changed/removed tools all represented); one server with an `unreachable` row; RSS output is well-formed XML with correctly escaped special characters in tool names/fields.
    - _Requirements: 3.2, 3.8, 3.9, 3.10_

- [x] 14. Final checkpoint: full suite
  - Ensure all tests pass, ask the user if questions arise: run `pnpm -r typecheck` and `pnpm test` (with default `FC_NUM_RUNS`), then re-run `pnpm test` with `$env:FC_NUM_RUNS = '1000'` for the five property tests only (`pnpm --filter @uninvited/gateway exec vitest run test/webhooks/sign.property.test.ts test/webhooks/payload.property.test.ts test/webhooks/dispatcher.property.test.ts test/cli-diff-ci.property.test.ts` and `pnpm --filter @uninvited/dashboard-server exec vitest run test/tracker/history.property.test.ts`), then `Remove-Item Env:FC_NUM_RUNS`.
  - Run `git status --short`; stage by explicit path with Conventional Commit subjects; never push unless asked.
  - _Requirements: all_

## Notes

- Commit rule: each task makes at most 2 commits, and a task's journal entry (`docs/kiro-journal/<date>-change-watch-<task>.md`) is committed in the same commit as the work it describes, never a separate commit.
- Single owners per wave to avoid file conflicts: `packages/gateway/src/webhooks/*` (tasks 1–3) are created fresh, no shared ownership; `console/routes.ts` and `console/types.ts` are owned by task 4 only (tasks 5–6 read but do not edit them); `hosted/store.ts`, `hosted/memory-store.ts`, `hosted/sqlite-store.ts` are owned by task 5 only; `hosted/backend.ts` is owned by task 6 only; `cli.ts` is owned by task 8 only; `apps/dashboard-server/src/main.ts` is owned by task 12.3 only and `apps/dashboard-server/src/app.ts` is owned by task 13.2 only, so the two files never collide even though both land around the same wave.
- A running `apps/dashboard-server` process picks up `TRACKER_SERVERS` and `TRACKER_INTERVAL_MS` only at startup, the same way it already picks up `HOSTED_MODE` and the other hosted environment variables only at startup.
- Every new workspace import crossing a package boundary is mapped in `tsconfig.json` `paths` and `vitest.config.ts` `resolve.alias` in the same task that introduces the import.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "8.1", "9.1", "11.1"] },
    { "id": 1, "tasks": ["1.3", "1.4", "9.2", "11.2"] },
    { "id": 2, "tasks": ["1.5", "2.1", "8.2", "8.3", "11.3", "12.1"] },
    { "id": 3, "tasks": ["2.2", "2.3", "3.1", "12.2", "12.3"] },
    { "id": 4, "tasks": ["3.2", "3.3", "4.1", "13.1"] },
    { "id": 5, "tasks": ["4.2", "4.3", "13.2", "12.4", "10"] },
    { "id": 6, "tasks": ["4.4", "5.1", "13.3"] },
    { "id": 7, "tasks": ["5.2"] },
    { "id": 8, "tasks": ["5.3", "6.1"] },
    { "id": 9, "tasks": ["6.2"] },
    { "id": 10, "tasks": ["6.3"] },
    { "id": 11, "tasks": ["6.4", "6.5"] }
  ]
}
```
