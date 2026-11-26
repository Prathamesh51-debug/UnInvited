# Design Document: local-console

## Overview

`uninvited ui` starts a loopback-only server that serves a React page and a JSON API. Every API route calls one `ConsoleBackend` interface. `LocalBackend` implements it by calling existing code (`parseConfig`, `readLock`/`writeLockAtomic`, `approveServer`/`evaluateTool`, the upstream connector and `UpstreamPolicy`, `createAuthority`, the file usage and revocation stores, the audit file). Hosted mode, human approval, and webhooks later add a backend and routes; the HTTP layer and UI stay.

Decisions:

- **Code location.** Server, `ConsoleBackend`, and `LocalBackend` live in `packages/gateway/src/console/`. A separate console package would depend on the gateway while the gateway's `ui` command depends on it: a cycle.
- **UI location.** A second Vite entry (`console.html`, `src/console/`) in `apps/dashboard`, built by `vite.console.config.ts`. It reuses `theme.css` (v02 tokens), `styles.css`, the diff table, the axe helpers, and the no-inline-style build test. A third app would copy all of these. The demo dashboard build and Docker image are unchanged.
- **Asset shipping.** The console build writes `packages/gateway/console-ui/` (git-ignored). Gateway `files` is `dist`, `bin`, `console-ui`. The server resolves `new URL('../console-ui/', import.meta.url)` from `dist/console/`, which works in a checkout and an installed package. Step 3 publishing runs `pnpm --filter @uninvited/dashboard build:console` in `prepack`. The gateway declares no dashboard dependency.
- **UI/server contract.** DTOs live in `console/types.ts`, exported as `@uninvited/gateway/console-types`. The dashboard imports types only, through `paths` and a Vitest alias to the source file (CI has no build step).
- No new dependencies.

## Architecture

```mermaid
graph TD
    B["Console_UI (bearer in sessionStorage)"] --> G
    subgraph SRV["uninvited ui (127.0.0.1)"]
        G["guard: Host, Origin, size, type"] --> A["session bearer"]
        A --> R["route table"]
        R --> CB["ConsoleBackend"]
        G --> ST["static console-ui/"]
    end
    CB --> LB["LocalBackend"]
    LB --> CFG["config (atomic rewrite)"]
    LB --> LOCK["lockfile"]
    LB --> UP["connector + UpstreamPolicy"]
    LB --> AU["Authority + key dir"]
    LB --> STO["usage and revocation stores"]
    LB --> REG["invitations.json, tokens.json"]
    LB --> LOG["audit.jsonl"]
    LB -->|"GET /events"| GW["serve --http gateway"]
    HOSTED["future HostedBackend"] -.-> CB
```

## Components and Interfaces

### ConsoleBackend (`console/backend.ts`)

```ts
export interface ConsoleBackend {
  info(): Promise<WorkspaceInfo>; // { id, kind: 'local', label, authority }
  listServers(): Promise<ServerView[]>;
  refreshServer(alias: string): Promise<ServerView>;
  addHttpServer(i: AddHttpServer): Promise<ServerView>; // headers: name -> 'env:NAME'
  removeServer(alias: string): Promise<void>;
  proposeStdioServer(i: StdioInput): Promise<StdioProposal>; // { proposalId, commandLine, cwd }
  confirmStdioServer(proposalId: string, commandLine: string): Promise<ServerView>;
  listTools(alias: string): Promise<ToolView[]>;
  approveIdentity(alias: string, expectedId: string): Promise<void>;
  approveTool(alias: string, tool: string, expectedFingerprint: string): Promise<ToolView>;
  listInvitations(): Promise<InvitationView[]>;
  createInvitation(i: CreateInvitation): Promise<CreatedInvitation>; // { view, token }: the only token-bearing result
  narrowInvitation(i: NarrowInvitation): Promise<CreatedInvitation>;
  revokeInvitation(id: string): Promise<InvitationView>;
  connectEntries(): Promise<ConnectEntries>; // placeholders only
  auditHistory(q: AuditQuery): Promise<AuditRow[]>;
  live: LiveSource; // configure(url, session?), disconnect(), status(), subscribe(fn)
  usage(): Promise<UsageRow[]>;
}
export class ConsoleError extends Error { code: ErrorCode; status: number }
```

`ErrorCode` is a closed union: `header_not_env`, `policy_denied`, `changed_since_viewed`, `identity_not_approved`, `key_unavailable`, `registry_unreadable`, `usage_unreadable`, plus the `InvitationError` codes. Messages are fixed text. Views: `ToolView { alias, name, fingerprint, pinned?, state: 'approved'|'new'|'changed'|'quarantined', diff? }` (diff values cut to 200 characters as in the audit log); `InvitationView { id, label, createdAt, expiresAt, tools, prefixes, rules, parentId?, revocationIds, status: 'active'|'expired'|'revoked', tokenKept }`.

### Routes (`console/routes.ts`)

One array `{ method, pattern, public?, handler }` drives routing and tests. Only `POST /api/session` is `public`.

| Route | Backend call |
|---|---|
| `POST /api/session` | secret exchange (no backend) |
| `GET /api/info`, `GET /api/servers` | `info`, `listServers` |
| `POST /api/servers`, `DELETE /api/servers/:alias`, `POST /api/servers/:alias/refresh` | add, remove, refresh |
| `POST /api/servers/stdio/propose`, `.../stdio/confirm` | propose, confirm |
| `GET /api/servers/:alias/tools` | `listTools` |
| `POST /api/servers/:alias/identity/approve`, `.../tools/:tool/approve` | approve |
| `GET/POST /api/invitations`, `POST .../narrow`, `POST .../:id/revoke` | list, create, narrow, revoke |
| `GET /api/connect`, `/api/usage`, `/api/audit` | connect, usage, history |
| `GET /api/live`, `POST/DELETE /api/live/source` | SSE relay, configure, disconnect |

### Server (`console/server.ts`, `guard.ts`, `session.ts`, `static.ts`)

Order: Host, Origin, static (non-`/api`), size and content type, bearer, route, backend. `guard.ts` calls the MCP SDK's `hostHeaderValidationResponse` and `originValidationResponse` with `['127.0.0.1','localhost','[::1]']` (as `http-serve.ts` does) and adds an exact-port check, since the SDK compares hostnames only. `session.ts` stores SHA-256 digests and compares with `timingSafeEqual`. The secret is `randomBytes(32).toString('base64url')`, printed once as `http://127.0.0.1:<port>/#secret=<value>`. A fragment never reaches the server or a Referer header. The UI posts it, keeps the session in `sessionStorage`, and clears the fragment with `history.replaceState`. Live streams use `fetch` with a reader, because `EventSource` cannot send a bearer header.

### LocalBackend modules (`console/local/`)

- `servers.ts`: rewrites the config: `UpstreamPolicy.checkUrl`, then `parseConfig` on the new text, then temp-file rename under a mutex. Stdio proposals are held in memory by unguessable id; confirm needs the exact `commandLine`. Status uses `resolveIdentity` and `evaluateIdentity`; stdio starts only on explicit refresh with an approved identity.
- `tools.ts`: `listAllTools` and `evaluateTool` (`pending` is `new`; quarantine with `tool_changed` is `changed`; other quarantine is `quarantined`). `approveTool` re-fetches, compares fingerprints, then `approveServer` and `writeLockAtomic`. `approveIdentity` calls `approveServer` with no tools. An http identity includes tool fingerprints, so a tool change there also needs `approveIdentity` (existing engine behavior).
- `invitations.ts`: calls `buildInvitation` and the narrowing function from `invitation-spec.ts`, extracted from `cli.ts` (duration, UTC range, `--arg`, `--max-calls` parsers, invite-then-narrow), so CLI and console cannot drift. The root key comes from `loadOrCreateRootKey` and never leaves this module. Registry: `<baseDir>/.uninvited/console/invitations.json` (metadata and `blockBudgets`); `tokens.json` (mode 0600) only for kept tokens. Revoke appends the last Revocation_Id; status checks every id in the chain.
- `audit.ts`: last 1 MiB, drop the partial first line and invalid lines, filter.
- `live.ts`: `defaultUpstreamPolicy` check, mint `uninvited__events` on `/events/` (session set only when the user supplies the gateway's), `fetch` the SSE stream, keep five fields, reconnect with capped backoff. The token stays in the closure.
- `usage.ts`, `connect.ts`: `UsageStore.peek` (new, read-only, both stores); `mcpEntry` from `init.ts` plus an http entry with a `<invitation>` placeholder.

### Command and UI

`uninvited ui` is dispatched in `bin/uninvited.mjs` like `serve`, via dynamic import of `dist/console/cli-ui.js`. It accepts `--config` and `--port` only. The UI has a tabbed shell (Servers, Tools, Invitations, Connect, Live, Usage) over a `ConsoleApi` interface with an HTTP implementation and a test fake. Tool diffs use `DiffTable`, extracted from `DiffPanel`. The Live view draws notes in hand-built SVG, colored by CSS class (no `style` attributes). One breakpoint at 600 px makes 375 px a single column.

## Data Models

`invitations.json`: `{ version: 1, items: InvitationRecord[] }` (view fields plus `budgets: { revocationId, maxCalls }[]`, no token text). `tokens.json`: `{ version: 1, tokens: Record<id, string> }`. Both are zod-parsed and written atomically; a parse failure raises `registry_unreadable` and leaves the file alone.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: No session, no success

For any route in the route table except `POST /api/session`, any method, path parameters, body, and `Authorization` value that is not a live session (absent, wrong scheme, truncated, a used secret, random text), the response is 401 and a spy backend records zero calls.

**Validates: Requirements 2.2, 2.6**

### Property 2: Host and Origin filter

For any generated Host that is not `127.0.0.1`, `localhost`, or `[::1]` with the bound port (other hostnames, other ports, userinfo, trailing dots, malformed text), and any Origin that is not `http://` plus an accepted Host, every request, including one with a valid session, gets 403 and no backend call. For any accepted Host and an absent or accepted Origin, the guard passes the request on.

**Validates: Requirements 3.1, 3.2, 3.3**

### Property 3: Console invitations equal CLI invitations and only narrow

For any valid invitation input and any generated call, the Verdict of the invitation created through the Local_Backend equals the Verdict of the one from `runCli(['invite', ...])`. For any narrowing chain through the Local_Backend and any call, a call the child allows is allowed by the parent.

**Validates: Requirements 7.1, 7.2, 7.3**

### Property 4: Approval allows exactly the approved fingerprints

For any generated upstream tool set, any subset approved through the Local_Backend, and any later mutation of some tools, a gateway on the same config and lockfile forwards a call if and only if the tool was approved and its current fingerprint equals the approved one. An approval with a stale expected fingerprint writes nothing.

**Validates: Requirements 6.3, 6.4, 6.6**

### Property 5: No secret in output

For any sequence of API requests, including failures, every response other than the Creation_Response and the session exchange, every access log line, and every stderr line contains none of: the Console_Secret, a session value, invitation text created in the run, or private key text.

**Validates: Requirements 7.5, 7.7, 13.1, 13.2, 13.3**

## Error Handling

- Guard and auth: 403, 413, 415, 401, 429 (exchange lockout), 404, 405 with `Allow`.
- `ConsoleError` maps to its status and `{ error: code }`. Any other throw is 500 `{ error: 'internal' }`; the message is never sent or logged.
- A failed config write removes the temp file and leaves the config unchanged. A failed revocation write returns 500 and leaves the status `active`, which is true because the gateway has not seen it.
- Live source failures change the reported status only.

## Testing Strategy

- Property tests use fast-check 4 with the shared setup and `testing.md` tags. Servers bind `127.0.0.1:0`; upstreams use `InMemoryTransport` or the echo HTTP server; no internet.
- Properties 1 and 2 iterate the route table, so a new route is covered automatically. Property 3 injects the same `Authority` and a temp key directory into both paths. Property 4 uses `createGateway` with an in-memory connector. Property 5 combines the route generator with real creation calls and scans captured output.
- Examples: `ui` argument parsing; secret single use, lockout, session cap; static traversal; stdio confirm mismatch; add http with a bad header or URL; registry unreadable; audit tail filters; live relay against `startHttpServe`; `peek`.
- UI: component tests with the fake `ConsoleApi`; axe at 375 px and 1280 px per view and state; a built-HTML test skipped when the assets are absent.

## Security Considerations

- Loopback only, no host option, no `ALLOWED_HOSTS` path. Bearer headers remove CSRF; Host and Origin checks remove DNS rebinding; the secret sits in a fragment and is single use.
- An stdio upstream runs a command, so the console requires the exact command text echoed back and runs nothing on add.
- Biscuit loads only through `biscuit-loader`; the authority binds Datalog parameters (invariant 10).
- New invariants for `security-invariants.md`: loopback-only binding with no host setting; every route except the exchange needs a session and passes Host and Origin checks; no root key export, and invitation text only in the Creation_Response.

## Dependencies

No new packages. New: `packages/gateway/src/console/*`, `invitation-spec.ts`. Changed: `cli.ts`, `usage-store.ts`, `bin/uninvited.mjs`, gateway `package.json` (`files`, `exports`), and `apps/dashboard` (second entry, `build:console`, alias for `console-types`).
