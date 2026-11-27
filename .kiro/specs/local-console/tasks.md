# Implementation Plan: local-console

## Overview

Add `uninvited ui`: a loopback-only console server, a `ConsoleBackend` interface with `LocalBackend`, and a console UI built as a second entry of `apps/dashboard`. Run `pnpm` after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import test functions from `vitest`, use `.js` suffixes in `packages/*`, tag properties `Property 1` to `Property 5` with `// Feature: local-console, Property n: <title>`, and never pass `numRuns`. Tests bind `127.0.0.1:0` only. Every new workspace import is mapped in `tsconfig.json` `paths` and `vitest.config.ts` `resolve.alias` so CI works without a build. No new dependencies. No task is optional. Commit only in the final checkpoint, staging by explicit path.

## Tasks

- [x] 1. Shared groundwork
  - [x] 1.1 Extract invitation building and add `UsageStore.peek`
    - New `packages/gateway/src/invitation-spec.ts`: move the duration, UTC range, `--arg`, `--max-calls` parsers and the invite-then-narrow sequence out of `cli.ts` (`buildInvitation`, `SpecInputError`); `cli.ts` imports them with unchanged output and exit codes.
    - `usage-store.ts`: add read-only `peek(id)` to the interface and both stores.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/cli*.test.ts test/usage-store*.test.ts test/invitation-spec.test.ts`
    - _Requirements: 7.1, 7.3, 11.2_

  - [x] 1.2 Console types and `ConsoleBackend`
    - `console/types.ts` (views, inputs, `ErrorCode`, `ConsoleError`), `console/backend.ts`, gateway `exports["./console-types"]`, dashboard `paths` and alias. Hygiene test: `apps/dashboard/src/console/` imports only `console-types` from the gateway, and `types.ts` imports no Node module.
    - Proof: `pnpm -r typecheck`
    - _Requirements: 4.1, 4.2, 4.4_

- [x] 2. LocalBackend
  - [x] 2.1 Servers and config editing
    - `console/local/servers.ts`: list with status, add and remove http, stdio propose and confirm, atomic rewrite under a mutex, `env:NAME` rule, policy and `parseConfig` checks, `resources` cleanup.
    - Tests: bad URL, bad header, remove with resources, mismatched or reused confirm leaves the file byte-identical, no process starts on list or propose.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/servers.test.ts`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.8_

  - [x] 2.2 Tools and approval
    - `console/local/tools.ts`: states, diff, `approveIdentity`, `approveTool` with the fingerprint check and `writeLockAtomic`.
    - Tests: each state, `changed_since_viewed` writes nothing, `identity_not_approved`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/tools.test.ts`
    - _Requirements: 6.1, 6.3, 6.4, 6.5, 6.7_

  - [x] 2.3 Invitations, registry, and usage
    - `console/local/invitations.ts`, `usage.ts`: create, narrow, list with status, revoke, registry and `tokens.json` (0600), zod parsing, `registry_unreadable`, budgets, `peek`.
    - Tests: no token text in the registry, kept token only on request, root key in no return value, descendants read `revoked`, `key_unavailable`, `usage_unreadable`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/invitations.test.ts`
    - _Requirements: 7.4, 7.5, 7.6, 7.7, 7.8, 8.1, 8.2, 8.3, 8.4, 8.5, 11.1, 11.3_

  - [x] 2.4 Audit history, live source, and connect entries
    - `console/local/audit.ts`, `live.ts`, `connect.ts`.
    - Tests: partial and invalid lines skipped; live relay and `unauthorized` against `startHttpServe` on `127.0.0.1:0`; no `Authorization` value in any returned data.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/audit.test.ts test/console/live.test.ts test/console/connect.test.ts`
    - _Requirements: 9.1, 9.3, 10.1, 10.2, 10.3, 10.4, 10.5_

  - [x] 2.5 Compose `createLocalBackend`
    - `console/local/local-backend.ts` wires the modules with injectable connector, policy, authority, key directory, clock, and fetch; export from `console/index.ts`.
    - Proof: `pnpm --filter @uninvited/gateway typecheck`
    - _Requirements: 4.1, 4.3_

  - [x] 2.6 Property test: console invitations equal CLI invitations and only narrow
    - **Property 3: Console invitations equal CLI invitations and only narrow**
    - **Validates: Requirements 7.1, 7.2, 7.3**
    - `test/console/invitation.property.test.ts`: compare `runCli invite` and the backend on generated input and calls; check narrowing chains.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/invitation.property.test.ts`

  - [x] 2.7 Property test: approval allows exactly the approved fingerprints
    - **Property 4: Approval allows exactly the approved fingerprints**
    - **Validates: Requirements 6.3, 6.4, 6.6**
    - `test/console/approval.property.test.ts`: in-memory upstream, temp config and lockfile, `createGateway` with a permissive authority check.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/approval.property.test.ts`

  - [x] 2.8 Edit tool resource mappings from the console
    - Backend: list and set the `resources` entry per server and tool (which argument holds the resource path), written atomically through the same config writer as 2.1, validated with `parseConfig`. A tool with no mapping stays denied (`tool_unmapped`, invariant 1); the console only makes the mapping editable, it never auto-maps.
    - UI: in the Tools view, a per-tool control to choose the resource argument from the tool's input schema (string properties only), with a clear "unmapped tools are denied" note. Axe zero violations, CSP-safe.
    - Tests: backend set/list/remove, invalid argument names rejected, unknown alias `not_found`; the local-backend integration test no longer edits the config by hand; UI test for choosing a mapping.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console` and `pnpm --filter @uninvited/dashboard test`

- [x] 3. Console server and command
  - [x] 3.1 Guard, session, limits, static
    - `console/guard.ts`, `session.ts`, `static.ts`, security headers, body limits, route table type.
    - Tests: secret single use, lockout after 10 failures, session cap, traversal, 413, 415, headers, no cookies.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/guard.test.ts test/console/session.test.ts test/console/static.test.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.7, 3.4, 3.5, 3.6, 3.7, 12.3_

  - [x] 3.2 Routes, live relay, access log
    - `console/routes.ts`, `server.ts` (`startConsoleServer`), SSE relay (4 streams), `ConsoleError` mapping, log of method, route template, status only.
    - Tests: each route against a fake backend; error mapping; relay emits five fields.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/routes.test.ts`
    - _Requirements: 3.3, 4.1, 10.4, 13.3_

  - [x] 3.3 `uninvited ui` and packaging
    - `console/cli-ui.ts` (`--config`, `--port` only, one stdout line, exit 2 on bad input, no browser, no `HOST` or `ALLOWED_HOSTS`), dispatch in `bin/uninvited.mjs`, gateway `files`, `.gitignore` entry for `packages/gateway/console-ui/`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/cli-ui.test.ts`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 12.2_

  - [x] 3.4 Property test: no session, no success
    - **Property 1: No session, no success**
    - **Validates: Requirements 2.2, 2.6**
    - `test/console/auth.property.test.ts`: iterate the route table with a spy backend.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/auth.property.test.ts`

  - [x] 3.5 Property test: Host and Origin filter
    - **Property 2: Host and Origin filter**
    - **Validates: Requirements 3.1, 3.2, 3.3**
    - `test/console/guard.property.test.ts`: generated hosts, ports, malformed text, and Origins, with and without a valid session.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/guard.property.test.ts`

  - [x] 3.6 Property test: no secret in output
    - **Property 5: No secret in output**
    - **Validates: Requirements 7.5, 7.7, 13.1, 13.2, 13.3**
    - `test/console/secrets.property.test.ts`: real `LocalBackend`, temp key directory, request sequences with creation calls, captured logs and stderr.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/console/secrets.property.test.ts`

- [x] 4. Console UI
  - [x] 4.1 Shell, API client, Servers and Tools views
    - `apps/dashboard/console.html`, `src/console/` (`main.tsx`, `ConsoleApp.tsx`, `consoleApi.ts`, `ServersView.tsx`, `ToolsView.tsx`), a fake API in `test/`. Extract `DiffTable` from `DiffPanel.tsx`. The stdio add flow shows the command warning and requires the typed command line.
    - Tests: fragment exchange and `replaceState`; add and remove; approve sends the viewed fingerprint; `changed` shows both columns; confirm gating; axe at 375 px and 1280 px.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/console-shell.test.tsx test/console-servers.test.tsx`
    - _Requirements: 4.4, 5.7, 6.2, 12.5_

  - [x] 4.2 Invitations, Connect, and Usage views
    - `InvitationsView.tsx` (create, narrow, list, revoke, creation dialog with copy and "keep this token"), `ConnectView.tsx`, `UsageView.tsx`.
    - Tests: token text absent from the DOM after the dialog closes; in-memory token fill; axe at both widths per state.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/console-invitations.test.tsx test/console-connect.test.tsx`
    - _Requirements: 9.2, 12.5, 13.4_

  - [x] 4.3 Live corkboard view
    - `LiveView.tsx`: SVG notes by kind, gateway URL and session form, `fetch` stream reader, history merge, filters.
    - Tests: filters, status banners, no `style` attribute, axe at both widths.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/console-live.test.tsx`
    - _Requirements: 10.6, 12.5_

  - [x] 4.4 Build configuration and built-asset check
    - `vite.console.config.ts` (entry `console.html`, `outDir` `../../packages/gateway/console-ui`), script `build:console`, `prepack` in the gateway `package.json`. Test `test/console-dist.test.ts`: no inline script body and no `style` attribute; skipped when not built.
    - Proof: `pnpm --filter @uninvited/dashboard build:console; pnpm --filter @uninvited/dashboard exec vitest run test/console-dist.test.ts`
    - _Requirements: 12.1, 12.2, 12.4_

- [x] 5. Documentation
  - [x] 5.1 README and steering
    - README "Console" section; `tech.md` layout, commands, build step; `security-invariants.md` additions.
    - Proof: `git diff --stat README.md .kiro/steering`
    - _Requirements: 14.1, 14.2, 14.3_

- [x] 6. Final checkpoint
  - [x] 6.1 Checkpoint: verify and commit
    - Ensure all tests pass, ask the user if questions arise: run `pnpm -r typecheck` and `pnpm test`, then `pnpm --filter @uninvited/dashboard build:console` and `pnpm test` again.
    - Run `git status --short`; stage by explicit path with Conventional Commit subjects, one commit per piece. Never push unless asked.
    - _Requirements: all_

## Notes

- Single owners per wave: `cli.ts` and `usage-store.ts` are 1.1; `bin/uninvited.mjs` and gateway `package.json` are 3.3 (1.2 adds only `exports` first; 4.4 adds `prepack` after 3.3); `ConsoleApp.tsx` is 4.1, 4.2, 4.3 in order.
- A running gateway applies config edits only after restart.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3", "2.4", "4.1"] },
    { "id": 2, "tasks": ["2.5", "3.1", "4.2"] },
    { "id": 3, "tasks": ["2.6", "2.7", "2.8", "3.2", "4.3"] },
    { "id": 4, "tasks": ["3.3", "3.4", "3.5", "3.6", "4.4"] },
    { "id": 5, "tasks": ["5.1"] },
    { "id": 6, "tasks": ["6.1"] }
  ]
}
```
