# Implementation Plan: human-approval

## Overview

Add an Approval_Gate between the two checks and the forward in `proxy.ts`, an approvals store (file-backed locally, memory-backed per hosted workspace), four console routes, and a console view with a rules editor. Task 1.1 fixes the contracts and the route table in `design.md`; after it, server and UI tasks run side by side, each testing against that table with its own fakes. No new dependencies. Run `pnpm` after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import test functions from `vitest`, use `.js` suffixes in `packages/*`, tag properties with `// Feature: human-approval, Property n: <title>`, never pass `numRuns`. Tests bind `127.0.0.1` only; clock and sleep are injected. Only task 4.1 edits `packages/gateway/src/approval/index.ts`.

## Tasks

- [x] 1. Shared contracts
  - [x] 1.1 Types, reason codes, route table, stubs
    - `approval/types.ts` (interfaces and limits from the design), `approval/index.ts`; six `approval_*` codes in `decision.ts`; three event kinds in `events.ts`; audit kind `approval` and `approvalId` in `audit.ts`.
    - `console/types.ts`: view types, `'approval'` in `AuditKind`, `APPROVAL_ROUTES`. `console/backend.ts`: `readonly approvals: ApprovalsPort`, with empty stubs in `local-backend.ts`, `hosted/backend.ts` (optional `approvals` option), and every test fake, so typecheck stays green.
    - `apps/dashboard/src/console/approvalsApi.ts` (interface only), `apps/dashboard/test/console-approvals-fake.ts`, and `packages/gateway/test/approval/store-contract.ts` (shared `ApprovalStore` suite).
    - Proof: `pnpm -r typecheck`
    - _Requirements: 4.4, 7.3, 10.3_

- [x] 2. Engine building blocks
  - [x] 2.1 Settings parser, printer, matcher, rules source
    - `approval/rules.ts` (`parseApprovalSettings`, `printApprovalSettings`, `matchRule`, `resourceOf`); `config.ts` adds `approvals` and `approvalDir`; `approval/file-rules-source.ts` (re-reads on change, rejects when unreadable) and `writeApprovalSettings` (other keys unchanged).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/rules.test.ts test/config.test.ts`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 13.1, 13.3_

  - [x] 2.2 Record builder and preview redaction
    - `approval/record.ts`: `buildRecord` (names only, 32-name cap, name filter, resource cut), `redactPreview`, `newRequestId`, `keyOf` with a per-gate HMAC key.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/record.test.ts`
    - _Requirements: 3.1, 3.2, 3.4_

  - [x] 2.3 Memory approval store
    - `approval/memory-store.ts`: `createMemoryApprovalStore(scope)`, write-once decisions, passes the contract suite.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/memory-store.test.ts`
    - _Requirements: 4.4, 5.5, 6.1, 7.3_

  - [x] 2.4 File approval store
    - `approval/file-store.ts`: `<id>.pending.json` and `<id>.decision.json` written with `wx`, owner-only directory, startup sweep, passes the contract suite.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/file-store.test.ts`
    - _Requirements: 4.4, 5.2, 5.5, 6.1_

  - [x] 2.5 Property 6: settings round trip
    - **Property 6: Approval settings round trip**
    - **Validates: Requirements 1.1, 1.2, 13.1, 13.2, 13.3**
    - `test/approval/settings.property.test.ts`
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/settings.property.test.ts`

- [x] 3. Console UI (against the route table, with fakes)
  - [x] 3.1 Pending approvals view
    - `ApprovalsView.tsx`: request list (alias, tool, resource, argument names, preview, state), Allow once and Deny, 2-second refresh and refetch on `approval_` events, messages for `not_found` and `conflict`.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/console-approvals.test.tsx`
    - _Requirements: 11.1, 11.2, 11.4_

  - [x] 3.2 Rules editor
    - `ApprovalRulesView.tsx`: rules, preview flag, `holdMs`, `graceMs`, `maxPending` within the limits; save through `ApprovalsApi`; axe check.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/console-approval-rules.test.tsx`
    - _Requirements: 1.6, 11.3, 11.4_

  - [x] 3.3 HTTP approvals client
    - `createApprovalsApi` in `approvalsApi.ts` for the four routes, with closed-code messages; tested with a `fetch` stub against `APPROVAL_ROUTES`.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/approvals-api.test.ts`
    - _Requirements: 7.1, 11.2, 11.3_

  - [x] 3.4 Wire into the local and hosted shells
    - `ConsoleApp.tsx` Approvals tab; `hosted/HostedApp.tsx`, `hosted/hostedApi.ts`, `main.tsx` build the API; `liveModel.ts` labels the three event kinds.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/console-shell.test.tsx test/console-approvals.test.tsx`
    - _Requirements: 11.1, 11.3_

- [x] 4. Gateway integration
  - [x] 4.1 Approval gate
    - `approval/gate.ts`: `createApprovalGate(deps)` per the design (injected `now`, `sleep`, `pollMs`, store, rules source, events, audit writer); compare-and-set consume, lapsed reuse, abort, `close()`. Export all from `approval/index.ts`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/gate.test.ts`
    - _Requirements: 2.1, 2.3, 2.4, 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 6.1, 6.2, 10.1, 12.1_

  - [x] 4.2 Gate stage in `decideCall` and two-pass `handleCall`
    - `decision.ts`: optional `gate` after all checks allow, before `commit`. `proxy.ts`: `approvalGate` option, pass 1 with the gate, pass 2 without it (fresh list and lock, same fingerprint), `approvalId` on the `call` line, `deniedText` for the six reasons, `close()` closes the gate. Take the abort signal from the handler context (check typings, else `onclose`). Tested with a stub gate.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/proxy-gate.test.ts test/proxy.test.ts`
    - _Requirements: 2.2, 2.5, 8.1, 8.2, 8.3, 10.2_

  - [x] 4.3 Console routes
    - `console/routes.ts`: the four routes, body validation, status mapping, `approval` in `AUDIT_KINDS`. Fake backend tests: statuses, bearer required, no cookie.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/approval-routes.test.ts`
    - _Requirements: 7.1, 11.3_

- [x] 5. Backends and wiring
  - [x] 5.1 Local approvals port
    - `console/local/approvals.ts`: `ApprovalsPort` over the file store and `writeApprovalSettings`; appends the decision line to `config.auditLog`; used by `local-backend.ts`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/local-approvals.test.ts`
    - _Requirements: 1.6, 4.1, 10.5, 13.3_

  - [x] 5.2 Hosted approvals port
    - `hosted/approvals.ts`: `ApprovalsPort` and a `RulesSource` over optional `StoredConfig.approvals`; rule edits do not call `onChange`; decision line goes to `data.audit`; used by `hosted/backend.ts`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/approvals.test.ts test/hosted/memory-store.test.ts test/hosted/sqlite-store.test.ts`
    - _Requirements: 1.1, 1.6, 9.2, 9.3, 10.5_

  - [x] 5.3 Per-workspace gate wiring
    - `hosted/workspace-gateways.ts`: one bounded memory store per workspace id, a gate per built gateway, `approvals(id)` accessor, cleared on close and `evict`. `apps/dashboard-server/src/hosted/routes.ts` passes it to `createHostedBackend`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hosted/workspace-gateways.test.ts`
    - _Requirements: 5.2, 9.2, 9.3_

  - [x] 5.4 Local `serve` wiring
    - `serve.ts`: file store from `approvalDir`, file rules source, and gate passed to `createGateway` in stdio and HTTP modes; closed on shutdown.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/serve.test.ts`
    - _Requirements: 5.2, 9.1_

- [x] 6. Correctness properties
  - [x] 6.1 Property 1: single release
    - **Property 1: A held call is forwarded at most once, and only after an Allow for its id**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.6, 12.2**
    - `test/approval/release.property.test.ts` (`fc.commands`: call, allow, deny, replay, clock step)
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/release.property.test.ts`

  - [x] 6.2 Property 2: no Allow, no forward
    - **Property 2: A call without an Allow is denied**
    - **Validates: Requirements 2.2, 4.5, 5.1, 5.2, 5.3, 5.4, 6.1**
    - `test/approval/default-deny.property.test.ts`
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/default-deny.property.test.ts`

  - [x] 6.3 Property 3: workspace isolation
    - **Property 3: Approval for one workspace never releases a call in another**
    - **Validates: Requirements 7.2, 7.3, 9.2**
    - `test/approval/isolation.property.test.ts` (includes a mistakenly shared store)
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/isolation.property.test.ts`

  - [x] 6.4 Property 4: no widening
    - **Property 4: Approval never widens authority**
    - **Validates: Requirements 2.5, 8.1, 8.2, 8.3**
    - `test/approval/no-widening.property.test.ts` (tool change, revoke, expiry, budget exhaustion)
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/no-widening.property.test.ts`

  - [x] 6.5 Property 5: no leakage
    - **Property 5: No output carries argument values or tokens**
    - **Validates: Requirements 3.1, 3.2, 3.3, 10.3, 10.4, 12.1**
    - `test/approval/no-leak.property.test.ts` (events, audit lines, MCP results, console responses; preview on and off)
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/no-leak.property.test.ts`

- [x] 7. Integration and documentation
  - [x] 7.1 Local end to end
    - `test/approval/e2e-local.test.ts`: in-memory transport and `node:http` on 127.0.0.1, `LocalBackend` sharing a temp `approvalDir`; allow, deny, hold limit then allow then retry, restart.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/approval/e2e-local.test.ts`
    - _Requirements: 5.2, 9.1, 12.1, 12.2_

  - [x] 7.2 Hosted end to end
    - `apps/dashboard-server/test/hosted/approvals.test.ts`: two workspaces over `/mcp/:id` and `/api/ws/*`; cross-workspace decision, key authentication, expiry.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/hosted/approvals.test.ts`
    - _Requirements: 7.1, 7.2, 9.2, 9.3_

  - [x] 7.3 Documentation and steering
    - `README.md` approval section (rules, console, reason codes, hold and retry, client wait limit unverified); `security-invariants.md` items 22 to 24; `tech.md` layout lines.
    - Proof: `node scripts/scan-secrets.mjs`
    - _Requirements: 3.3, 10.4, 12.1_

- [x] 8. Final checkpoint
  - [x] 8.1 Full verification
    - Run `pnpm -r typecheck`, `pnpm test`, and `node scripts/scan-secrets.mjs`; with `$env:FC_NUM_RUNS = '1000'` run the six property files. Fix failures in the owning task's files. Ensure all tests pass, ask the user if questions arise.
    - Proof: all exit 0
    - _Requirements: 1.1, 13.2_

## Notes

- Each task makes at most 2 commits, with its journal entry in the same commit as the work. The entry goes in `docs/kiro-journal/`, named like the existing entries with `human-approval` and the task id.
- Commits follow `tech.md`: Conventional Commits, explicit paths, no `git add -A`.
- No task is optional. Tasks in one wave edit disjoint files, so they can run in parallel.
- The final checkpoint is task 8.1, alone in the last wave.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3", "2.4", "3.1", "3.2", "3.3", "4.2", "4.3"] },
    { "id": 2, "tasks": ["2.5", "3.4", "4.1", "5.1", "5.2"] },
    { "id": 3, "tasks": ["5.3", "5.4", "6.1", "6.2", "6.3", "6.4", "6.5"] },
    { "id": 4, "tasks": ["7.1", "7.2", "7.3"] },
    { "id": 5, "tasks": ["8.1"] }
  ]
}
```
