# Design Document: hosted-mode

## Overview

Hosted mode lets a visitor use UnInvited from the live site without a terminal: get a workspace with no sign-up, add a remote MCP server by HTTPS URL or the built-in demo server, approve tools, map resources, create, narrow and revoke invitations, watch live calls, and copy a personal gateway URL and the Kiro `mcp.json` entry. The scripted scenarios stay as the Watch page.

The design adds one new `ConsoleBackend` (`createHostedBackend`) over a `WorkspaceStore`, a hosted `UpstreamPolicy` and pinned connector for SSRF protection, a per-workspace gateway behind `POST /mcp/<workspaceId>`, and a hosted UI mode. Existing code is reused through small seams (ports) instead of copies: the local console modules, `http-serve` request handling, `createAuthorityCheck`, and the console route table.

Language: TypeScript 7, ESM, erasable syntax, as in `tech.md`.

### Assumptions

- A1: `node:sqlite` is used. Checked on Node 24.11.1 with no flags: `require('node:sqlite')` and `new DatabaseSync(':memory:')` work, stdout stays clean, and one `ExperimentalWarning: SQLite is an experimental feature` goes to stderr (as with Biscuit, DR-3). It is harmless to the protocol.
- A2: Hosted mode is switched on by `HOSTED_MODE=1`. Without it the server behaves as before (Watch only). With it, a missing or invalid `UNINVITED_MASTER_KEY` stops startup.
- A3: Persistence is declared by the operator with `DATA_PERSISTENT=1`. The server cannot detect a disk, so the default is ephemeral and the UI shows the banner. The Render Free instance has no persistent disk: data is lost on restart or deploy until the operator attaches a disk to a paid instance and sets `DATA_DIR` to its mount path.
- A4: One server process. Counters, rate limits and gateway caches are in memory or in the one SQLite file; there is no multi-instance coordination.
- A5: Hosted upstreams accept ports 443 and 8443 only.
- A6: Upstream header values (for example an upstream API key) are accepted as literals, stored sealed, and never shown again. `env:` references are not used in hosted mode.
- A7: Tokens are never kept by the server in hosted mode (`tokenKept` is always false). Narrowing needs the parent token pasted in.
- A8: Kiro's `${VAR}` expansion in `url` or `headers` is unverified; the entry shows the literal placeholder `<invitation>`.
- A9: Master key rotation is out of scope; envelopes carry a version tag so it can be added.

## Architecture

```mermaid
graph TD
  B[Browser: hosted UI] -->|Bearer workspace key| API[/api/ws/* console routes/]
  B -->|POST /api/workspaces| CR[create workspace]
  K[Kiro or any MCP client] -->|Bearer invitation| M[/mcp/:id/]
  K -->|Bearer workspace key| E[/events/:id/]
  API --> HB[HostedBackend]
  M --> WG[WorkspaceGateways cache]
  WG --> GW[createGateway per workspace]
  HB --> ST[(WorkspaceStore: sqlite or memory)]
  GW --> ST
  GW -->|pinned HTTPS| UP[remote MCP server]
  GW -->|in-process| DEMO[demo upstream]
  HB --> DEMO
```

Module placement (new code in bold):

| Location | Content |
|---|---|
| `packages/authority/src/rootkey.ts` | `generateRootKey(b)`, `rootKeyFromText(b, text)`; take the loader's module, never import Biscuit |
| `packages/gateway/src/hosted/` | `crypto.ts`, `store.ts` (interfaces), `memory-store.ts`, `sqlite-store.ts`, `ssrf.ts`, `policy.ts`, `connector.ts`, `ports.ts` (hosted adapters), `backend.ts`, `workspace-gateways.ts`, `limits.ts`, `index.ts`; `test-support.ts` (test-only) |
| `packages/gateway` (changed) | `proxy.ts` gets `lockStore`; `http-serve.ts` exposes `createMcpHandler`; `console/local/{servers,tools,invitations}.ts` take ports; `console/types.ts`, `console/routes.ts` exports |
| `apps/dashboard-server/src/hosted/` | workspace routes, `/mcp/:id` and `/events/:id` mounting, auth, demo upstream, config, quota wiring, `main.ts` startup |
| `apps/dashboard/` | `app.html`, `src/console/hosted/` (entry, landing, key forms, gateway panel, banner) |

URL layout (one server, one port):

| Path | Content |
|---|---|
| `/` | hosted app (signed-out state is the landing page: Create workspace, Enter existing key, Watch the demo). Without `HOSTED_MODE`, `/` is the scenario dashboard as today |
| `/watch` | scenario dashboard (existing entry `index.html`) |
| `/api/scenarios`, `/api/sandbox/*` | unchanged |
| `POST /api/workspaces` | public, creates a workspace |
| `/api/ws/*` | the console route table, authenticated by workspace key |
| `POST /mcp/:id`, `GET /events/:id` | hosted gateway and live stream |
| `/api/hosted/status` | public: `{hosted, ephemeral}` |
| `/healthz` | unchanged |

## Components and Interfaces

### WorkspaceStore

All data access goes through a handle bound to one workspace, so no method can name another workspace.

```ts
interface WorkspaceStore {
  create(rec: NewWorkspace, cap: number): Promise<'ok' | 'full'>;   // atomic cap check
  find(id: string): Promise<WorkspaceRecord | undefined>;
  scope(id: string): WorkspaceData;                                  // bound handle
  count(): Promise<number>;
  expireIdle(beforeMs: number): Promise<number>;
  close(): Promise<void>;
}
interface WorkspaceRecord { id; keyHash; sealedRootKey; rootPublic; session; createdAtMs; lastSeenMs; demoChanged: boolean }
interface WorkspaceData {
  touch(nowMs: number): Promise<void>;
  setKeyHash(hash: string): Promise<void>;
  delete(): Promise<void>;
  config: { load(): Promise<StoredConfig>; save(c: StoredConfig): Promise<void> };
  lock: { read(): Promise<string | undefined>; write(text: string): Promise<void> };
  registry: { list(): Promise<RegistryRow[]>; put(r: RegistryRow): Promise<void> };   // secret-free
  usage: UsageStore;             // existing interface
  revocations: RevocationStore;  // existing interface
  audit: { append(line: string): Promise<void>; recent(limit: number): Promise<string[]> };  // bounded
  setDemoChanged(v: boolean): Promise<void>;
}
```

- `sqlite-store.ts` uses `DatabaseSync` on `DATA_DIR/uninvited.sqlite`, `journal_mode=WAL`, `foreign_keys=ON`, `user_version` migrations. Every table has `workspace_id` as the first primary-key column and every statement filters on it. Usage increments are one `UPDATE ... RETURNING`. Creation and audit trimming use `BEGIN IMMEDIATE`.
- `memory-store.ts` implements the same interface over Maps for tests. One contract test suite runs against both (memory and `:memory:` SQLite).
- Audit keeps the newest `WS_AUDIT_ROWS` lines per workspace; the append deletes older rows in the same transaction.
- `StoredConfig` holds typed upstream records `{alias, url, headers: {name: sealedValue}}` and resource mappings. It cannot represent a stdio server, so hosted mode has no process-spawning input path.

### Crypto (`hosted/crypto.ts`)

- Master key: `UNINVITED_MASTER_KEY`, base64, exactly 32 bytes after decoding, else startup fails naming only the variable. Two subkeys come from HKDF-SHA256 with distinct `info` strings: `enc` (AES-256-GCM) and `mac` (workspace-key hashing).
- Envelope: `v1.<nonce>.<ciphertext>.<tag>` (base64url), 12-byte random nonce, AAD `purpose|workspaceId|label`. A ciphertext copied to another workspace or purpose fails to open. `open` returns a closed error, never plaintext fragments.
- Sealed values: the Biscuit root private key (`rootkey`) and upstream header values (`hdr|alias|name`).
- Workspace key: `uiw1.<workspaceId>.<secret>`, secret 32 random bytes (base64url). The id is public (it appears in the gateway URL). The server stores `HMAC-SHA256(mac subkey, secret)` and compares with `timingSafeEqual`. HMAC rather than a slow password hash because the secret has 256 bits of entropy, so brute force is infeasible, and keying with the master key means a leaked database alone cannot confirm a guess. Rotation stores a new hash, so the old key stops working at once.
- No cookies: the browser stores the key in `localStorage` and sends `Authorization: Bearer <key>`. Without ambient credentials there is no CSRF; `Origin` is still checked on every state-changing method.

### SSRF protection (`ssrf.ts`, `policy.ts`, `connector.ts`)

`classifyAddress(ip)` is default-deny. It parses its own input (IPv4 dotted, decimal, octal, hex forms; IPv6 compressed, expanded, zone-free, IPv4-mapped and IPv4-compatible) into bytes, then accepts only:

- IPv4 outside: `0/8`, `10/8`, `100.64/10` (CGNAT, includes `100.100.100.200`), `127/8`, `169.254/16` (includes `169.254.169.254`), `172.16/12`, `192.0.0/24` (includes `192.0.0.192`), `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4`.
- IPv6 only inside `2000::/3` and outside `2001::/23`, `2001:db8::/32`, `2002::/16` (6to4), `3fff::/20`. Everything else is rejected, which covers `::`, `::1`, `::ffff:0:0/96` (mapped: classified by the embedded IPv4, then rejected if that is reserved), `64:ff9b::/96` and `64:ff9b:1::/48` (NAT64, rejected whole), `fc00::/7` (includes `fd00:ec2::254`), `fe80::/10`, `fec0::/10`, `ff00::/8`.

`createHostedPolicy(opts)` implements `UpstreamPolicy`: `https` only, no userinfo, port in {443, 8443}, hostname not an IP literal in a reserved class and not `localhost` or ending `.local`, `.internal`, `.localdomain`; timeouts 5 s connect, 30 s response; 4 MiB cap. `checkUrl` is synchronous (the interface requires it), so DNS vetting is the connector's job.

`createHostedConnector(deps)` returns an `UpstreamConnector` for `http` servers:

```text
connect(server):
  url = new URL(server.url); policy.checkUrl(url)
  addrs = await resolver(url.hostname)           // exactly one resolution per connection
  if addrs empty or any addr rejected by classifyAddress -> PolicyError('host_denied')
  ip = addrs[0]                                   // vetted and pinned
  fetch = pinnedFetch(ip, url)                    // https.request({ host: ip, port, servername: url.hostname,
                                                  //   headers: { host: url.host }, agent: false, signal })
  return StreamableHTTPClientTransport(url, { fetch: policedFetch(policy, fetch), headers: opened })
```

- A 3xx response is returned as is and never followed (`redirect` handling is absent from the pinned fetch), so the SDK reports the connection as failed.
- TLS verifies the certificate against the original hostname (`servername`), while the socket goes to the vetted IP.
- Rejecting when any answer is reserved defeats mixed answers; the single resolution defeats rebinding.
- Seams: `resolver`, and `requestImpl` (defaults to `node:https`). Tests inject both. The loopback allowance for tests is `testOnlyAllowAddress` in `hosted/test-support.ts`, not exported from `index.ts`, never read from env; a hygiene test checks that `ssrf.ts`, `policy.ts`, `connector.ts` read no `process.env` and that production sources do not import `test-support`.
- The connector for the demo server (below) is checked first by exact URL `uninvited-demo://crypt-files`. User URLs fail `https`-only policy, so this scheme cannot be supplied by users.

### HostedBackend (`createHostedBackend`)

Implements `ConsoleBackend` for one authenticated workspace. It composes the existing local modules through ports instead of reimplementing them:

| Port | Local adapter (existing behavior) | Hosted adapter |
|---|---|---|
| `ConfigPort { load(): GatewayConfig; save(...) }` | config file under a mutex | `data.config`, opening sealed headers |
| `LockPort { read(): LockFile; write(lock) }` | `readLock` / `writeLockAtomic` | `data.lock`, same serialize/parse functions |
| `RegistryPort` | `invitations.json` | `data.registry` (no token text) |
| `KeyPort { privateKey(): PrivateKey }` | key directory | unseals the workspace root key per call; the key object is not cached across requests |

- Stdio methods (`proposeStdioServer`, `confirmStdioServer`) reject with `ConsoleError('policy_denied', 403)`. `addHttpServer` runs `policy.checkUrl`, the DNS vetting through the connector's resolve step, header rules, and the server quota.
- `connectEntries()` returns only `http`: `{"url":"<PUBLIC_BASE_URL>/mcp/<id>","headers":{"Authorization":"Bearer <invitation>"}}`. `ConnectEntries.stdio` becomes optional.
- `WorkspaceInfo` gains `kind: 'hosted'` and optional `hosted: { gatewayUrl, ephemeral, session, demo: { present, changed }, quotas }`.
- `live.subscribe` attaches to the workspace event bus; `configure` is a no-op reporting `connected`.
- Mutations that change config, lock or resources call `onChange(id)`, which bumps the workspace generation so the cached gateway is rebuilt.
- Invitations: the shared `invitation-spec` and the authority package build every token; `session` input must equal the workspace session or fail `session_invalid`.

### Hosted gateway (`workspace-gateways.ts`, `/mcp/:id`)

`createMcpHandler(opts)` is extracted from `startHttpServe`: it holds the per-request logic (Host and Origin validation, token extraction through `AsyncLocalStorage`, one stateless transport per request, `serveEvents`). `startHttpServe` calls it, so the local `serve --http` behavior is unchanged and its tests guard the refactor. The dashboard server calls the same handler per workspace.

`WorkspaceGateways.get(id)` returns a cached `Gateway` (LRU, at most `MAX_LIVE_GATEWAYS`, default 32, evicted gateways are closed) built from:

- `config`: in-memory `GatewayConfig` from the store, `authority: 'required'`, `lockfile` and `auditLog` unused;
- `lockStore`: new `GatewayOptions.lockStore` (`read`, `write`); default is the file functions;
- `audit`: an `AuditSink` appending lines to the bounded store audit;
- `events`: the workspace event bus (kept across rebuilds, bounded count of buses);
- `authority`: `createAuthorityCheck` with that workspace's root public key, resources, store-backed usage and revocation stores (a store error denies, invariant 14), `getToken: currentBearerToken`, and `session = record.session`;
- `connector`: the hosted connector with the demo case.

Session binding: the stateless transport never supplies a session. The gateway session of a workspace is its stored random `session`; an invitation carrying a session fact works only if it equals this value. Isolation does not rely on it: each workspace has its own root key, so a token minted in workspace A fails signature verification in B.

`POST /mcp/:id`: unknown id returns 404 with the same body as a wrong path (no existence oracle beyond the public id); calls per minute per workspace (`WS_CALLS_PER_MINUTE`) return 429; the MCP body limit is 1 MiB. `GET /events/:id` requires the workspace key as bearer and reuses `serveEvents` with `authorizeEvents = key check`.

### Demo upstream (`apps/dashboard-server/src/hosted/demo.ts`)

Built from `createCryptFilesServer({ changeling })` in `@uninvited/demo-servers`, connected through an `InMemoryTransport` linked pair inside the connector for the exact demo URL. No socket is opened, so there is no SSRF surface. The server is rebuilt when the workspace flag flips: `PUT /api/ws/demo/changeling {changed}` stores the flag, bumps the generation, and the next listing shows a changed description, so the identity and tool fingerprints no longer match the pins ("Not who you invited"). `demo-servers` is injected into the hosted backend as a `DemoUpstream` interface because `@uninvited/gateway` must not depend on it (demo-servers already depends on gateway). Resource mappings are not seeded, so the user sees default deny first.

### Server wiring (`apps/dashboard-server`)

- Config adds `HOSTED_MODE`, `UNINVITED_MASTER_KEY`, `DATA_DIR`, `DATA_PERSISTENT`, `PUBLIC_BASE_URL`, `MAX_WORKSPACES`, `WORKSPACE_IDLE_TTL_MS`, `WORKSPACE_CREATE_MAX`, `WS_MAX_SERVERS`, `WS_MAX_TOOLS`, `WS_MAX_INVITATIONS`, `WS_CALLS_PER_MINUTE`, `WS_AUDIT_ROWS`, parsed with the existing `positiveInt` style (`ConfigError` names the variable only).
- `app.ts` routes: static route map (`/` to `app.html` when hosted, `/watch` to `index.html`), `/mcp/:id` and `/events/:id` handled before the generic body read, `Origin` checked for POST, PUT, PATCH and DELETE,
 workspace key check for `/api/ws/*` reusing `console/guard.ts` and `console/routes.ts` (mounted under `/api/ws` with the hosted backend resolved per request from the bearer key), per-IP rate limit for `POST /api/workspaces` (reuse `rate-limit.ts`), and a periodic idle sweep calling `expireIdle`.
- `main.ts` builds the `WorkspaceStore` (SQLite when `DATA_DIR` is writable and `node:sqlite` is available, otherwise refuses to start in hosted mode rather than silently falling back, so data loss is explicit, not surprising), the crypto context from `UNINVITED_MASTER_KEY`, the demo upstream factory, and the `WorkspaceGateways` cache, then passes them into `createApp`.
- CSP stays `default-src 'self'`; hosted routes add no new origins.

## Data Models

```ts
interface NewWorkspace { id: string; keyHash: string; sealedRootKey: string; rootPublic: string; session: string; createdAtMs: number }
interface StoredConfig {
  servers: Array<{ alias: string; url: string; headers: Record<string, string /* sealed */> }>;
  resources: Record<string, Record<string, { arg: string }>>;
}
interface RegistryRow { id: string; label: string; createdAtMs: number; expiresAtMs: number; tools: string[]; prefixes: string[]; rules: InvitationRuleSummary; parentId?: string; revocationIds: string[] }
```

- `StoredConfig` and `RegistryRow` mirror the existing `GatewayConfig.servers`/`resources` and `InvitationView` shapes so the local invitation and tools modules work unchanged against the hosted ports; no token text or header plaintext appears in either.
- `WorkspaceRecord.sealedRootKey` and `StoredConfig.servers[].headers` values are envelopes from `hosted/crypto.ts`; everywhere else in the store, values are plain (ids, labels, timestamps, rule summaries), matching invariant 17's "no token text" scope while still letting audit and registry rows be searched.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Workspace isolation

For any two distinct workspaces A and B created by the hosted backend, and any sequence of console API calls made with A's workspace key, no call ever returns, modifies, or deletes any server, tool mapping, invitation, usage counter, revocation, or audit row that belongs to B.

**Validates: Requirements 2.1, 2.2, 2.6**

### Property 2: SSRF filter rejects every reserved address and never connects elsewhere

For any address drawn from the reserved ranges (loopback, link-local, private, CGNAT, multicast, reserved, documentation, cloud-metadata, in any accepted encoding: IPv4 decimal/octal/hex, IPv6 compressed/expanded, IPv4-mapped, 6to4, NAT64), `classifyAddress` rejects it, and for any hostname whose resolved addresses are only such addresses, the hosted connector never opens a socket to any address other than none at all (the attempt is refused before connecting).

**Validates: Requirements 3.1, 3.2, 3.3, 3.4**

### Property 3: Encryption round-trips and rejects tampering

For any plaintext byte string and any workspace id and purpose, sealing then opening the envelope with the same master key, workspace id, and purpose returns the original plaintext; for any single-bit flip in the sealed envelope, or any attempt to open it with a different workspace id or purpose, opening fails and returns no plaintext.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 4: Hosted invitations equal local invitations and only narrow

For any invitation specification and any narrowing chain built from it, the token the hosted backend creates has the same tools, resource prefixes, rules, and fingerprint bindings as the token the local `invite`/`narrow` path builds from the same inputs, and every narrowing step removes authority rather than adding it.

**Validates: Requirements 6.1, 6.2, 6.3**

### Property 5: The hosted gateway denies whatever the authority check denies

For any call context and any authority check outcome, `POST /mcp/:id` allows the call if and only if both the tool-identity check and the authority check allow it; any authority denial, revocation, exhausted budget, or usage/revocation store error results in the call being denied.

**Validates: Requirements 7.1, 7.2, 7.3, 7.4**

### Property 6: No secret ever leaves the one-time response

For any sequence of hosted API calls, including workspace creation, key rotation, invitation creation and narrowing, config edits, and error paths, no HTTP response body, response header, server log line, or audit row contains the workspace key secret, the root private key, the master key, or invitation token text, except the `token` field of the single creation response that produced it and the `key` field of the single workspace-creation or rotation response that produced it.

**Validates: Requirements 2.3, 4.4, 8.4, 9.2**

## Error Handling

### Startup failures

**Condition**: `HOSTED_MODE=1` with a missing, malformed, or wrong-length `UNINVITED_MASTER_KEY`, or with `DATA_DIR` unwritable when SQLite is required.
**Response**: the process exits with a non-zero code and one stderr line naming only the variable, never a value.
**Recovery**: the operator fixes the environment variable and restarts.

### Workspace not found or key mismatch

**Condition**: `/api/ws/*`, `/mcp/:id`, or `/events/:id` with an unknown id, or a key whose hash does not match.
**Response**: 404 for an unknown workspace id, 401 for a wrong key on a known id; both bodies are the same shape so a client cannot distinguish "wrong key" from "no such workspace" by status code pattern alone beyond the two codes already used elsewhere in the console (`not_found`, `unauthorized`).
**Recovery**: the browser prompts for the key again; the user re-enters or re-creates a workspace.

### SSRF policy or DNS vetting failure

**Condition**: `addHttpServer` or a later connection attempt resolves to a reserved address, or the URL fails the scheme/port/userinfo checks.
**Response**: `ConsoleError('policy_denied', 403)` with no DNS or IP detail in the message.
**Recovery**: the user supplies a different URL; the UI explains only that the address is not reachable from the hosted gateway.

### Quota exceeded

**Condition**: server count, tool count, invitation count, audit size, or workspace cap is at its limit.
**Response**: `ConsoleError('too_many', 429)` for per-workspace quotas; `503` with a plain-text body for the global workspace cap at creation time (matching the existing dashboard `capacity` pattern in `app.ts`).
**Recovery**: the user removes an item or waits; the UI shows the specific quota that was hit.

### Store failure (usage, revocation, config, registry)

**Condition**: the SQLite file is locked, corrupt, or the process cannot write it.
**Response**: calls that depend on the failing store deny (`authority_error` for usage/revocation, `config_invalid`/`registry_unreadable` for console reads), matching invariant 14 and the existing `ConsoleError` codes; nothing is allowed by default.
**Recovery**: operator inspects `DATA_DIR`; the workspace remains usable once the store call succeeds again.

### Ephemeral data loss

**Condition**: the process restarts or redeploys without `DATA_PERSISTENT=1`.
**Response**: all workspaces are gone; a previously issued workspace key returns 404 for every workspace id.
**Recovery**: none within the app; the UI's ephemeral banner sets the expectation up front.

## Testing Strategy

### Unit tests

- `crypto.ts`: envelope round-trip, tamper rejection, wrong-key rejection, missing/short/malformed `UNINVITED_MASTER_KEY` at startup.
- `ssrf.ts`: table of specific reserved addresses per range and encoding (one example per class, e.g. `169.254.169.254`, `::ffff:169.254.169.254`, `0251.0.0.1` octal loopback, `0x7f.0.0.1` hex loopback) plus one accepted public example.
- `sqlite-store.ts` and `memory-store.ts`: a shared contract test file run against both; creation cap, idle expiry, audit trimming, concurrent increment via `usage.increment`.
- `workspace-gateways.ts`: cache eviction at `MAX_LIVE_GATEWAYS`, rebuild on generation bump, cached gateway reused when nothing changed.
- `backend.ts`: stdio rejected, header sealing round-trip through `addHttpServer` then `listServers` (no plaintext in `ServerView`), demo changeling toggle.
- Hosted route wiring: `/api/workspaces` rate limit, `/mcp/:id` unknown id, wrong key on `/events/:id`.

### Property-based tests (fast-check, 100+ iterations)

- Properties 1–6 above, each its own test file under `packages/gateway/test/hosted/` or `apps/dashboard-server/test/hosted/` as the code under test dictates.
- Property 2 additionally runs a metamorphic check: for any accepted public IP, re-encoding it (decimal vs. octal vs. hex, or IPv6 compressed vs. expanded) yields the same accept/reject verdict.

### Integration tests

- End-to-end hosted flow against a real `node:http` server on `127.0.0.1:0`: create workspace, add the demo server, approve, map a resource, mint an invitation, call `/mcp/:id`, see an ALLOW event on `/events/:id`, revoke, see the next call denied.
- `smoke.mjs`: existing four checks unchanged (they hit `/watch` paths or are updated to the new layout per task 8); one added hosted check behind a flag so the scheduled smoke job (which targets the public site, not a local test run) is not forced to create workspaces on every run unless the operator enables it.

## Security Considerations

- Every invariant in `security-invariants.md` 1–17 applies; this spec specifically extends 2 (normalization, unchanged, reused), 5/6/7 (no secrets logged, extended to the master key and workspace keys), 8 (Host/Origin, reused), 11 (upstream policy, replaced by the stricter hosted policy for this mode only — local mode keeps `defaultUpstreamPolicy`), 13 (events carry five fields, reused), 14 (budgets/revocation deny on store error, reused).
- New invariants are proposed for `security-invariants.md` (task 10): SSRF default-deny with DNS pinning, workspace isolation as a first-class guarantee, workspace-key hashing with HMAC under the master key, at-rest encryption of root keys and header values, and no process spawning in hosted mode.
- The hosted gateway and local `serve --http` share `createMcpHandler`, so a correctness fix to Host/Origin or body limits benefits both; a hosted-only concern (per-workspace routing, per-workspace rate limit) stays in the dashboard-server layer.

## Dependencies

- No new npm packages. `node:sqlite` and `node:crypto` are Node built-ins (A1 confirms `node:sqlite` loads on Node 24.11.1 with no flags). `node:dns/promises` (`lookup`) resolves hostnames for the hosted connector.
- `apps/dashboard-server` gains a devDependency-free runtime dependency on `@uninvited/demo-servers` (already a dependency of `@uninvited/gateway`; dashboard-server does not yet depend on it directly and must add it as `workspace:*`) for the in-process demo upstream.
- `apps/dashboard` gains no new npm dependency; the hosted UI reuses `apps/dashboard/src/console/*` components.
