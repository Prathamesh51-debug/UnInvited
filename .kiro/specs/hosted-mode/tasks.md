# Implementation Plan: hosted-mode

## Overview

Add a hosted `ConsoleBackend` (`createHostedBackend`) over a `node:sqlite`-backed `WorkspaceStore`, a hardened SSRF-safe `UpstreamPolicy` and pinned connector, a per-workspace gateway at `POST /mcp/:id`, an in-process demo upstream, and a hosted UI mode served alongside the existing scenario dashboard from `apps/dashboard-server`. Reuse existing modules through small ports rather than copies: local console modules, `http-serve`'s request logic, `createAuthorityCheck`, and the console route table. No new npm dependencies; `node:sqlite`, `node:crypto`, `node:dns/promises` are Node built-ins. `apps/dashboard-server` adds a workspace dependency on `@uninvited/demo-servers`. Run `pnpm` after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import test functions from `vitest`, use `.js` suffixes in `packages/*`, tag properties `Property 1` to `Property 6` with `// Feature: hosted-mode, Property n: <title>`, never pass `numRuns`. Tests never reach the internet: DNS resolution and the outbound request implementation are injected seams; a test-only loopback allowance lives in `hosted/test-support.ts` and is never read from an environment variable. Every new workspace import is mapped in `tsconfig.json` `paths` and `vitest.config.ts` `resolve.alias`.

## Tasks

- [x] 1. Shared groundwork
  - [x] 1.1 Root-key helpers and hosted crypto
    - `packages/authority/src/rootkey.ts`: extract `generateRootKey(b)` and `rootKeyFromText(b, text)` from `keystore.ts` so hosted code can create and parse a Biscuit key pair without touching the file-based store; export from `index.ts`.
    - `packages/gateway/src/hosted/crypto.ts`: `deriveSubkeys(masterKeyBase64)` (HKDF-SHA256, `enc`/`mac` info strings, throws naming only `UNINVITED_MASTER_KEY` on bad length), `seal`/`open` (AES-256-GCM envelope `v1.<nonce>.<ciphertext>.<tag>`, AAD `purpose|workspaceId|label`), `hashWorkspaceKey`/`verifyWorkspaceKey` (HMAC-SHA256 with `timingSafeEqual`), `newWorkspaceKey()` (`uiw1.<id>.<secret>`).
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/rootkey.test.ts` and `pnpm --filter @uninvited/gateway exec vitest run test/hosted/crypto.test.ts`
    - _Requirements: 4.1, 4.2, 4.5_

  - [x] 1.2 SSRF classifier and hosted upstream policy
    - `packages/gateway/src/hosted/ssrf.ts`: `classifyAddress(ip)` parsing IPv4 (dotted, decimal, octal, hex) and IPv6 (compressed, expanded, IPv4-mapped, 6to4, NAT64 prefix) into bytes, default-deny against the reserved ranges listed in the design.
    - `packages/gateway/src/hosted/policy.ts`: `createHostedPolicy()` implementing `UpstreamPolicy` (https only, no userinfo, port 443/8443, hostname not a literal reserved IP or `localhost`/`.local`/`.internal`/`.localdomain`).
    - `packages/gateway/src/hosted/test-support.ts` (test-only, not exported from `index.ts`): `testOnlyAllowAddress` seam.
    - Hygiene test: `ssrf.ts`, `policy.ts` read no `process.env`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/ssrf.test.ts test/hosted/policy.test.ts`
    - _Requirements: 3.1, 3.2_

- [x] 2. Workspace store
  - [x] 2.1 Store interfaces and in-memory implementation
    - `packages/gateway/src/hosted/store.ts`: `WorkspaceStore`, `WorkspaceData`, `WorkspaceRecord`, `StoredConfig`, `RegistryRow` as in the design.
    - `packages/gateway/src/hosted/memory-store.ts`: `createMemoryWorkspaceStore()` over Maps; bounded audit (`WS_AUDIT_ROWS`), atomic creation cap, `expireIdle`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/memory-store.test.ts`
    - _Requirements: 1.1, 1.2, 2.3, 2.4, 2.5, 5.5, 8.3_

  - [x] 2.2 SQLite implementation and shared contract tests
    - `packages/gateway/src/hosted/sqlite-store.ts`: `createSqliteWorkspaceStore(dbPath)` using `node:sqlite` `DatabaseSync`, WAL mode, migrations by `user_version`, every table keyed by `workspace_id` first, `BEGIN IMMEDIATE` for creation and audit trimming.
    - `test/hosted/store-contract.ts`: shared suite run against both stores (creation cap, idle expiry, audit trimming, concurrent `usage.increment`, isolation of `scope(id)` handles).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/sqlite-store.test.ts test/hosted/memory-store.test.ts`
    - _Requirements: 1.1, 1.2, 2.3, 2.4, 2.5_

  - [x] 2.3 Property test: workspace isolation
    - **Property 1: Workspace isolation**
    - **Validates: Requirements 2.1, 2.2, 2.6**
    - `test/hosted/isolation.property.test.ts`: generate two workspace ids and a sequence of Console_API-shaped store operations against both the memory and SQLite store; assert no operation under key A observes or changes data under id B.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/isolation.property.test.ts`

  - [x] 2.4 Property test: SSRF classifier and connector pinning
    - **Property 2: SSRF filter rejects every reserved address and never connects elsewhere**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4**
    - `test/hosted/ssrf.property.test.ts`: generate addresses in each reserved range across accepted encodings; assert rejection; generate a fake resolver returning only reserved addresses and assert the connector (stub from task 3.2) never issues a request.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/ssrf.property.test.ts`

  - [x] 2.5 Property test: encryption round-trip and tamper rejection
    - **Property 3: Encryption round-trips and rejects tampering**
    - **Validates: Requirements 4.1, 4.2, 4.3**
    - `test/hosted/crypto.property.test.ts`: generate plaintexts, workspace ids, purposes; round-trip through `seal`/`open`; flip a random byte and assert `open` fails; open under a different id or purpose and assert failure.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/crypto.property.test.ts`

- [x] 3. SSRF-safe connector and demo upstream
  - [x] 3.1 Hosted connector with DNS pinning
    - `packages/gateway/src/hosted/connector.ts`: `createHostedConnector(deps)` returning an `UpstreamConnector` for `http` servers only; single `resolver` call, `classifyAddress` check on every answer, pinned `https.request` with `servername` set to the original hostname, no redirect following, policy timeouts and size cap via the existing `policedFetch` shape from `upstream.ts`.
    - Tests: single resolution per attempt, rejects when any answer is reserved, rejects 3xx bodies being followed, TLS `servername` matches original host while socket targets the vetted IP (using `requestImpl` and `resolver` seams).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/connector.test.ts`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [x] 3.2 In-process demo upstream
    - `packages/gateway/src/hosted/demo.ts`: `DemoUpstream` interface (`connect(changeling): Promise<Transport>`), implemented in `apps/dashboard-server/src/hosted/demo.ts` using `createCryptFilesServer` and `InMemoryTransport.createLinkedPair()` from `@uninvited/demo-servers`; wired into `createHostedConnector` for the exact scheme `uninvited-demo://crypt-files`.
    - `apps/dashboard-server/package.json`: add `@uninvited/demo-servers` as a `workspace:*` dependency; update `tsconfig.json` paths and `vitest.config.ts` alias.
    - Tests: no socket opened (spy on `net.connect`/`tls.connect`), changeling toggle changes the listed tool description.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/hosted/demo.test.ts`
    - _Requirements: 5.3, 5.4_

- [x] 4. Hosted backend
  - [x] 4.1 Extract ports from local console modules
    - `packages/gateway/src/console/local/servers.ts`, `tools.ts`, `invitations.ts`: introduce `ConfigPort`, `LockPort`, `RegistryPort`, `KeyPort` interfaces and accept them as optional dependencies, defaulting to the existing file-based implementations so `LocalBackend` behavior is unchanged.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console`
    - _Requirements: 6.1_

  - [x] 4.2 `createHostedBackend`
    - `packages/gateway/src/hosted/backend.ts`: implements `ConsoleBackend` using the ports from 4.1 over one workspace's `WorkspaceData`; stdio methods reject `policy_denied`; `addHttpServer` runs the hosted policy and connector resolution; `connectEntries()` returns `http` only with the `<invitation>` placeholder; quota checks (`WS_MAX_SERVERS`, `WS_MAX_TOOLS`, `WS_MAX_INVITATIONS`) raise `too_many`; mutations call an injected `onChange(id)`.
    - `console/types.ts`: add `kind: 'hosted'`, optional `hosted` field to `WorkspaceInfo`; make `ConnectEntries.stdio` optional.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/backend.test.ts`
    - _Requirements: 1.3, 1.4, 2.1, 2.2, 4.4, 5.1, 5.2, 5.5, 6.1, 6.2, 6.3, 6.5, 9.3, 11.1, 11.2, 11.3_

  - [x] 4.3 Property test: hosted invitations equal local and only narrow
    - **Property 4: Hosted invitations equal local invitations and only narrow**
    - **Validates: Requirements 6.1, 6.2, 6.3**
    - `test/hosted/invitation.property.test.ts`: compare the hosted backend's `createInvitation`/`narrowInvitation` against the shared `invitation-spec` builder used by the CLI and `LocalBackend`, on generated inputs and narrowing chains.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/invitation.property.test.ts`

- [x] 5. Checkpoint: backend and store
  - [x] 5.1 Checkpoint: backend and store
    - Ensure all tests pass, ask the user if questions arise: run `pnpm --filter @uninvited/gateway exec vitest run test/hosted test/console` and `pnpm --filter @uninvited/gateway typecheck`.

- [x] 6. Hosted gateway and HTTP wiring
  - [x] 6.1 Extract `createMcpHandler` from `startHttpServe`
    - `packages/gateway/src/http-serve.ts`: move the per-request logic (Host/Origin check, token extraction, stateless transport, `serveEvents`) into an exported `createMcpHandler(opts)`; `startHttpServe` calls it unchanged. Add optional `GatewayOptions.lockStore` in `proxy.ts` (default: the existing file functions) so a gateway can be built without a lockfile path.
    - Tests: existing `http-serve` tests continue to pass unchanged, proving the refactor is behavior-preserving.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/http-serve.test.ts test/proxy.test.ts`
    - _Requirements: 7.1, 7.6_

  - [x] 6.2 `WorkspaceGateways` cache
    - `packages/gateway/src/hosted/workspace-gateways.ts`: `createWorkspaceGateways(deps)` with `get(id)` returning a cached `Gateway` (LRU, `MAX_LIVE_GATEWAYS`, evicted gateways closed), rebuilt on a workspace's change generation, wired to `createAuthorityCheck` with that workspace's root public key, resources, usage/revocation stores, and `session`.
    - Tests: cache reuse when unchanged, rebuild on generation bump, eviction closes the gateway, a store error during authority check denies the call.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/workspace-gateways.test.ts`
    - _Requirements: 7.1, 7.2, 7.3, 7.4_

  - [x] 6.3 Property test: hosted gateway denies whatever authority denies
    - **Property 5: The hosted gateway denies whatever the authority check denies**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4**
    - `test/hosted/gateway-deny.property.test.ts`: generate call contexts and authority outcomes (including store errors) against a `WorkspaceGateways`-built gateway over `InMemoryTransport`; assert ALLOW iff both checks allow.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/gateway-deny.property.test.ts`

  - [x] 6.4 Dashboard-server hosted routes
    - `apps/dashboard-server/src/hosted/`: `config.ts` (new env vars: `HOSTED_MODE`, `UNINVITED_MASTER_KEY`, `DATA_DIR`, `DATA_PERSISTENT`, `PUBLIC_BASE_URL`, `MAX_WORKSPACES`, `WORKSPACE_IDLE_TTL_MS`, `WORKSPACE_CREATE_MAX`, `WS_MAX_SERVERS`, `WS_MAX_TOOLS`, `WS_MAX_INVITATIONS`, `WS_CALLS_PER_MINUTE`, `WS_AUDIT_ROWS`); `routes.ts` (`POST /api/workspaces`, `/api/ws/*` mounting `console/routes.ts` resolved per request by bearer key, `/api/hosted/status`); `main.ts` startup building the store, crypto context, demo upstream, and `WorkspaceGateways`.
    - `app.ts`: mount `POST /mcp/:id` and `GET /events/:id` ahead of the generic body read using `createMcpHandler`; serve `/` as the hosted landing page when `HOSTED_MODE` is set and `/watch` as the existing dashboard; per-IP rate limit on `POST /api/workspaces` reusing `rate-limit.ts`; periodic `expireIdle` sweep.
    - Tests: `/api/workspaces` rate limit and capacity 503; `/mcp/:id` unknown id 404; `/events/:id` wrong key 401; `/` and `/watch` route correctly with and without `HOSTED_MODE`.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/hosted`
    - _Requirements: 1.1, 1.2, 1.4, 7.5, 8.1, 8.2, 9.1, 10.1, 10.2, 10.3, 10.4_

  - [x] 6.5 Property test: no secret in any hosted response or log
    - **Property 6: No secret ever leaves the one-time response**
    - **Validates: Requirements 2.3, 4.4, 8.4, 9.2**
    - `test/hosted/secrets.property.test.ts`: real hosted backend and routes against a temp SQLite file, generated request sequences including creation, rotation, invitation creation/narrowing, config edits, and forced errors; captured responses, logs, and audit rows scanned for the workspace key secret, root key text, master key, and any invitation token text outside the one allowed field per creation response.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/hosted/secrets.property.test.ts`

- [x] 7. Checkpoint: hosted gateway and server
  - [x] 7.1 Checkpoint: hosted gateway and server
    - Ensure all tests pass, ask the user if questions arise: run `pnpm -r typecheck` and `pnpm test`.

- [x] 8. Hosted UI
  - [x] 8.1 Landing, key handling, and shell
    - `apps/dashboard/app.html`, `src/console/hosted/` (`main.tsx`, `HostedApp.tsx`, `Landing.tsx`, `KeyForms.tsx` with "copy and warn once" and "enter existing key", `hostedApi.ts` using `localStorage` and `Authorization: Bearer`); `vite.config.ts` or a new `vite.app.config.ts` entry building to `apps/dashboard-server`'s served static root; stdio controls in the reused `ServersView` hidden behind a `hosted` prop.
    - Tests: key shown once and not re-derivable from the DOM after the dialog closes, "enter existing key" exchange, stdio add form hidden, axe zero violations at 375 px and 1280 px.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/hosted-shell.test.tsx test/hosted-landing.test.tsx`
    - _Requirements: 1.1, 1.3, 1.5, 1.6, 3.7_

  - [x] 8.2 Gateway panel, ephemeral banner, and demo toggle
    - `apps/dashboard/src/console/hosted/GatewayPanel.tsx` (gateway URL, Kiro `mcp.json` entry with the `<invitation>` placeholder, copy buttons), `EphemeralBanner.tsx`, a changeling toggle control added to the reused `ToolsView` for the Demo_Upstream.
    - Tests: banner shown exactly when `hosted.ephemeral` is true, connect entry has no stdio section, changeling toggle calls the right endpoint, axe zero violations at both widths.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/hosted-gateway-panel.test.tsx`
    - _Requirements: 5.4, 9.1, 9.2, 11.1, 11.2, 11.3_

- [x] 9. Deployment and documentation
  - [x] 9.1 Dockerfile and deploy docs
    - `Dockerfile`: copy `apps/dashboard-server`'s new dependency on `@uninvited/demo-servers` into the run stage (already partially copied for the gateway; verify the `servers/crypt-files` behavior directory is present), no new build steps.
    - `docs/deploy.md`: document `HOSTED_MODE`, `UNINVITED_MASTER_KEY`, `DATA_DIR`, `DATA_PERSISTENT`, `PUBLIC_BASE_URL`, and the quota variables; state plainly that the Render Free instance has no persistent disk and data is lost on restart or redeploy until a paid instance with an attached disk sets `DATA_DIR` to its mount path.
    - Proof: `git diff --stat Dockerfile docs/deploy.md`
    - _Requirements: 9.1, 9.3_

  - [x] 9.2 Smoke script and workflow
    - `scripts/smoke-lib.mjs`: update the `root` check's path if `/` now serves the hosted landing page when deployed with `HOSTED_MODE`; add a hosted check gated by an opt-in flag so the scheduled `smoke.yml` run (which targets the public, possibly non-hosted, deployment) is unaffected unless explicitly enabled.
    - `.github/workflows/smoke.yml`: no change unless the hosted check needs a new input; document the flag in `smoke.mjs`'s own usage text.
    - Proof: `node scripts/smoke.mjs <url>` against a locally started `apps/dashboard-server` test instance in a Vitest integration test.
    - _Requirements: 10.2, 10.4_

  - [x] 9.3 README, product.md, and security-invariants.md
    - README: add a "Hosted mode" section describing the flow and its honest limits (ephemeral by default, HTTPS-only remote upstreams, no stdio).
    - `product.md`: remove or reword the "Hosted self-serve mode is not built" and "It is local only" non-goal language to describe what hosted mode now does and does not do.
    - `security-invariants.md`: add invariants for SSRF default-deny with DNS pinning, workspace isolation, workspace-key hashing under the master key, at-rest encryption of root keys and header values, and no process spawning in hosted mode.
    - Proof: `git diff --stat README.md .kiro/steering/product.md .kiro/steering/security-invariants.md`
    - _Requirements: all_

- [ ] 10. Final checkpoint
  - [-] 10.1 Checkpoint: verify and commit
    - Ensure all tests pass, ask the user if questions arise: run `pnpm -r typecheck` and `pnpm test`, then `pnpm --filter @uninvited/dashboard build:console` (unaffected by this spec) and `pnpm test` again to confirm no regression.
    - Run `git status --short`; stage by explicit path with Conventional Commit subjects; never push unless asked.
    - _Requirements: all_

## Notes

- Commit rule: each task makes at most 2 commits, and a task's journal entry (`docs/kiro-journal/<date>-hosted-mode-<task>.md`) is committed in the same commit as the work it describes, never a separate commit.
- Single owners per wave to avoid file conflicts: `console/types.ts` is owned by 4.2; `console/local/{servers,tools,invitations}.ts` are owned by 4.1 only (4.2 reads but does not edit them); `http-serve.ts` and `proxy.ts` are owned by 6.1; `apps/dashboard-server/src/app.ts` is owned by 6.4; `apps/dashboard-server/package.json` is owned by 3.2.
- A running `apps/dashboard-server` process picks up `HOSTED_MODE` and the other hosted environment variables only at startup.
- Tasks marked with `*` are property-based test tasks that must still be implemented; this spec marks no test task optional for skipping, the `*` marks only fast-check property tests that validate a specific design property as called out in the workflow's testing conventions.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1", "4.1"] },
    { "id": 2, "tasks": ["2.2", "3.1"] },
    { "id": 3, "tasks": ["2.3", "2.4", "2.5", "3.2", "4.2"] },
    { "id": 4, "tasks": ["4.3", "5.1", "6.1"] },
    { "id": 5, "tasks": ["6.2", "8.1"] },
    { "id": 6, "tasks": ["6.3", "6.4", "8.2"] },
    { "id": 7, "tasks": ["6.5", "9.1", "9.2"] },
    { "id": 8, "tasks": ["7.1", "9.3"] },
    { "id": 9, "tasks": ["10.1"] }
  ]
}
```
