# Design Document: change-watch

## Overview

Change-watch adds three independent ways to notice a tool change, a denial, or an identity mismatch without opening the console: webhooks (local and hosted), a GitHub Action for CI, and a public tracker of a fixed, operator-configured list of public MCP servers. All three read from existing gateway state (events, the lockfile, `diffTools`) and none of them weakens either check in `product.md`. Language: TypeScript 7, ESM, erasable syntax, Node 24 built-ins only, as in `tech.md`.

Assumptions:

- A1: Webhooks subscribe to the existing in-process `GatewayEvents` bus (`events.ts`); local webhooks attach to the local gateway's bus, hosted webhooks attach per workspace to the bus `createWorkspaceGateways` already keeps (`workspace-gateways.ts`). No new transport-level event source is introduced.
- A2: A webhook delivery is an HTTP POST with a JSON body built only from `GatewayEvent` fields (`kind`, `ts`, `alias`, `tool`, `reason`) plus the webhook's own metadata (id, delivery id, event sequence). It never carries a `CallContext.args`, a header value, or token text, matching invariant 13.
- A3: "Approval pending" is not currently an event kind. `tool_pending` is visible only through `pins.ts`/`cli.ts` evaluation, not through `GatewayEvents`. This design adds no new event kind for it in Phase 1 (see Non-goals); the webhook event-type list offered to users is the subset of `GatewayEventKind` in `events.ts` that are already emitted (`tool_quarantined` for "tool changed/quarantined", `call_denied`, and a new identity-changed classification derived from existing `call_denied` events with `reason: 'identity_mismatch'`). No gateway code changes to add a new kind.
- A4: Slack and Discord payload formats are additional serializations of the same minimal event, built with the same template placeholders already approved for other outbound text (kind, alias, tool, reason, timestamp); no args or secrets ever reach a template.
- A5: `diff --ci` reuses `pins.ts` (`evaluateIdentity`, `evaluateTool`) and `lockfile.ts` (`readLock`), the same functions `cli.ts diff` uses, so CI and the local CLI always agree on what counts as a change.
- A6: The tracker's "public remote MCP server" list is operator-configured only (an environment variable or config file read at hosted-mode startup), never accepted from a visitor. The list defaults to empty, and the design does not claim any entry in it supports unauthenticated `tools/list`; that is unverified per entry and stated in the UI and README.
- A7: The tracker's periodic fingerprinting reuses the hosted SSRF policy (`hosted/policy.ts`) and pinned connector (`hosted/connector.ts`) unchanged; tracker code adds no second SSRF implementation.
- A8: History storage reuses the existing `WorkspaceStore`/`sqlite-store.ts` pattern (one more table, keyed append-only rows, bounded by a row cap per server) rather than a new storage engine. The tracker's rows are not scoped to any workspace; they belong to the operator-level store, so they are a new top-level table, not a `workspace_id`-scoped one, and carry no workspace id.

## Architecture

```mermaid
graph TD
  subgraph Local gateway process
    LGW[createGateway] --> LEV[GatewayEvents]
    LEV --> LWH[Local webhook dispatcher]
    LWH -->|HTTPS/HTTP per default UpstreamPolicy| EP1[User endpoint]
  end

  subgraph Hosted dashboard-server process
    WG[createWorkspaceGateways] --> WEV[per-workspace GatewayEvents]
    WEV --> HWH[Hosted webhook dispatcher]
    HWH -->|hosted connector + SSRF policy| EP2[User endpoint]
    HWH --> SEAL[(sealed webhook secrets in WorkspaceStore)]

    TRK[Tracker scheduler] -->|hosted connector + SSRF policy| PUB[Public MCP servers]
    TRK --> TSTORE[(tracker_history table)]
    TSTORE --> TPAGE[/tracker page/]
    TSTORE --> TRSS[/tracker.rss feed/]
  end

  subgraph CI
    GHA[action.yml / composite action] --> CLI[uninvited diff --ci]
    CLI --> LOCK[uninvited.lock]
    CLI --> UP[configured servers]
    CLI --> SUM[GITHUB_STEP_SUMMARY]
  end
```

The three parts share no runtime process boundary beyond what already exists (local gateway, dashboard-server, repo CI); they share code: the SSRF policy/connector pair, `GatewayEvents`, `pins.ts`/`lockfile.ts`, and the sealed-storage primitives in `hosted/crypto.ts`.

## Components and Interfaces

This section covers all three parts in turn. Part-specific data models are consolidated in the single **Data Models** section below, and part-specific error handling in the single **Error Handling** section below.

### Part 1: Webhooks

**`packages/gateway/src/webhooks/types.ts`** (new, shared by local and hosted):

```pascal
STRUCTURE WebhookEventType
  VARIANT ToolChanged      // GatewayEvent.kind = 'tool_quarantined' with reason 'tool_changed'
  VARIANT ToolQuarantined  // GatewayEvent.kind = 'tool_quarantined' (any reason)
  VARIANT CallDenied       // GatewayEvent.kind = 'call_denied'
  VARIANT IdentityChanged  // GatewayEvent.kind = 'call_denied' or 'tool_quarantined' with reason 'identity_mismatch'
END STRUCTURE

STRUCTURE WebhookFormat
  VARIANT Generic   // flat JSON
  VARIANT Slack     // { text: string } with blocks
  VARIANT Discord   // { content: string } with embeds
END STRUCTURE

STRUCTURE WebhookDefinition
  id: String                 // opaque, random, used in delivery URLs/logs, never the secret
  url: String
  format: WebhookFormat
  subscribedTypes: Set<WebhookEventType>
  secretSealed: String        // sealed in hosted mode; local mode stores a file-permission-protected secret (see Security)
  createdAtMs: Integer
  disabledAtMs: Integer OPTIONAL   // set after exhausting retries repeatedly; see Delivery
END STRUCTURE

STRUCTURE WebhookPayload   // the ONLY fields ever serialized
  webhookId: String
  deliveryId: String        // unique per attempt-group, stable across retries of the same delivery
  kind: WebhookEventType
  ts: String                 // ISO 8601, from GatewayEvent.ts
  alias: String OPTIONAL
  tool: String OPTIONAL
  reason: ReasonCode OPTIONAL
END STRUCTURE
```

**`packages/gateway/src/webhooks/classify.ts`**: pure function mapping a `GatewayEvent` to zero or more `WebhookEventType` values (a single event can match more than one subscribed type, e.g. `tool_quarantined` with `reason: 'identity_mismatch'` matches both `ToolQuarantined` and `IdentityChanged`; each matching webhook receives one delivery per matched type it subscribes to, to keep the payload shape per type simple and avoid overloading one body with multiple semantics).

```pascal
FUNCTION classifyEvent(e: GatewayEvent) -> Set<WebhookEventType>
  types <- {}
  IF e.kind = 'tool_quarantined' THEN
    types.add(ToolQuarantined)
    IF e.reason = 'tool_changed' THEN types.add(ToolChanged)
    IF e.reason = 'identity_mismatch' THEN types.add(IdentityChanged)
  IF e.kind = 'call_denied' THEN
    types.add(CallDenied)
    IF e.reason = 'identity_mismatch' THEN types.add(IdentityChanged)
  RETURN types
END FUNCTION
```

**`packages/gateway/src/webhooks/sign.ts`**:

```pascal
FUNCTION signPayload(secret: Bytes, bodyBytes: Bytes, timestamp: String) -> String
  // timestamp is the sender's current time in seconds since epoch, as a decimal ASCII string
  mac <- HMAC_SHA256(secret, timestamp + "." + bodyBytes)
  RETURN "v1=" + hex(mac)
END FUNCTION

FUNCTION verifySignature(secret: Bytes, bodyBytes: Bytes, timestamp: String, header: String, nowSeconds: Integer, windowSeconds: Integer) -> Boolean
  IF abs(nowSeconds - parseInt(timestamp)) > windowSeconds THEN RETURN false   // replay window
  expected <- signPayload(secret, bodyBytes, timestamp)
  RETURN constantTimeEqual(header, expected)
END FUNCTION
```

Delivery sends two headers: `X-UnInvited-Timestamp: <timestamp>` and `X-UnInvited-Signature: v1=<hex hmac>`, matching the shape of `verifyWorkspaceKey`'s existing constant-time comparison style in `hosted/crypto.ts`. The receiver-side `verifySignature` function ships so the project's own tests and documented examples can demonstrate correct verification; it is not run by UnInvited itself (UnInvited is the sender, not a webhook receiver), but its presence as a reusable, tested function is what the correctness property below verifies.

**`packages/gateway/src/webhooks/dispatcher.ts`**:

```pascal
INTERFACE WebhookDispatcher
  enqueue(def: WebhookDefinition, event: GatewayEvent) -> Void   // non-blocking; drops on a full queue, recording a GatewayEvent-free internal counter, never crashing the caller
  close() -> Promise<Void>
END INTERFACE

FUNCTION createWebhookDispatcher(deps) -> WebhookDispatcher
  // deps.fetchImpl: the policed fetch (local: policedFetch(defaultUpstreamPolicy), hosted: pinned connector's fetch)
  // deps.rateLimiter: existing RateLimiter shape from dashboard-server/rate-limit.ts, reused by injection
  // deps.queueCapacity: bounded FIFO per webhook id (default 50); enqueue beyond capacity drops the oldest pending, never blocks
  // deps.maxAttempts: default 5, exponential backoff with jitter, capped delay (e.g. 1s, 2s, 4s, 8s, 16s)
  // deps.timeoutMs: per-attempt timeout (default 5000ms), using the same AbortController pattern as policedFetch's connect timeout
  ...
END FUNCTION
```

### Console additions (Part 1)

`ConsoleBackend` (local and hosted) gains:

```pascal
INTERFACE ConsoleBackend  // existing interface, new members
  listWebhooks() -> Promise<List<WebhookView>>              // never includes the secret
  createWebhook(input: {url, format, subscribedTypes}) -> Promise<CreatedWebhook>   // CreatedWebhook includes the secret once
  removeWebhook(id: String) -> Promise<Void>
END INTERFACE
```

Both `LocalBackend` and `createHostedBackend` implement these the same way other members are implemented: the hosted one validates the URL with `createHostedPolicy()` and seals the secret before storing; the local one validates with `defaultUpstreamPolicy()` and stores the secret as local file content. `createWebhook`'s URL check happens before any secret is generated, so a rejected URL never creates a half-stored webhook (mirrors invariant 1's default-deny spirit and the atomic-cap pattern in `WorkspaceStore.create`).

The console route table (`console/routes.ts`) gains `GET/POST /api/webhooks` and `DELETE /api/webhooks/:id`, following the existing pattern (`obj(c.body)`, `json(...)`, `ConsoleError` codes). The React console (`apps/dashboard/src/console/`) gains a `WebhooksView.tsx` modeled on `InvitationsView.tsx` (the component that already shows a secret exactly once in a creation dialog).

### Delivery policy and rate limiting

- Local webhooks: URL checked with the existing `defaultUpstreamPolicy()` (`https`, or `http` for loopback, no userinfo) from `upstream-policy.ts`. No new policy type.
- Hosted webhooks: URL checked with `createHostedPolicy()` and connected through `createHostedConnector()` exactly as remote upstream servers are (A7), so DNS pinning, redirect rejection, and reserved-address rejection are inherited, not reimplemented.
- Per-workspace (hosted) / per-process (local) rate limit on deliveries: a token bucket keyed by webhook id, reusing the `RateLimiter` shape from `dashboard-server/rate-limit.ts` (local mode gets its own small instance; hosted mode adds a `webhook` group to the existing limiter's `groups` map, following how `hostedRateGroups` already adds `wsmcp`).
- Bounded queue per webhook (default 50 pending deliveries); exceeding it drops the oldest undelivered item rather than growing unbounded or blocking the gateway's event emission (events.ts's `emit` already treats a throwing subscriber as non-fatal — see `catch {}` in `createGatewayEvents` — and the dispatcher's subscriber callback never throws, only enqueues).
- Delivery timeout per attempt and bounded retries with exponential backoff (A2's `deps.maxAttempts`/`deps.timeoutMs`); after the configured attempts are exhausted the delivery is dropped and, after repeated full-exhaustion, the webhook can be marked `disabledAtMs` (visible in the console; no silent infinite retry).

### Part 2: GitHub Action and `diff --ci`

**`packages/gateway/src/cli.ts`** gains a `--ci` flag on the existing `diff` command (not a new command, since "it connects to configured servers, compares with the committed lock, and exits non-zero on change" is exactly what `diff` already does per-server — `--ci` changes only output shape and scope):

```pascal
// usage: uninvited diff --ci [--config <path>]
// Unlike plain "diff <alias> [tool]", "--ci" iterates every server in the config (no alias argument),
// reusing the same evaluateIdentity/evaluateTool/diffTools calls diff already makes per server.
FUNCTION runDiffCi(config: GatewayConfig, lock: LockFile, connector: UpstreamConnector) -> {exitCode: 0 | 1 | 2, markdown: String}
  sections <- []
  anyChange <- false
  FOR EACH server IN config.servers DO
    idOutcome <- resolveIdentity(server, config.baseDir, connector)
    IF NOT idOutcome.ok THEN
      sections.add(renderUnavailable(server.alias, idOutcome))
      anyChange <- true   // cannot verify => treated as a change for CI purposes, never silently "ok"
      CONTINUE
    idEval <- evaluateIdentity(lock.servers[server.alias]?.identity, idOutcome.id)
    IF idEval.state != 'approved' THEN
      sections.add(renderIdentitySection(server.alias, idEval))
      anyChange <- true
      CONTINUE
    tools <- fetchTools(connector, server, config.baseDir)
    added <- [], changed <- [], removed <- []
    FOR EACH tool IN tools DO
      pin <- lock.servers[server.alias]?.tools[tool.name]
      ev <- evaluateTool(true, pin, tool)
      IF pin IS undefined THEN added.add(tool)
      ELSE IF ev.state != 'approved' THEN changed.add({tool, diff: ev.diff, state: ev.state})
    FOR EACH (name, pin) IN (lock.servers[server.alias]?.tools ?? {}) DO
      IF NOT tools.any(t => t.name = name) THEN removed.add(name)
    IF added.nonEmpty OR changed.nonEmpty OR removed.nonEmpty THEN anyChange <- true
    sections.add(renderServerSection(server.alias, added, changed, removed))
  RETURN {exitCode: anyChange ? 1 : 0, markdown: renderMarkdown(sections)}
END FUNCTION
```

`renderServerSection` produces a markdown table per server: "Added" (tool name, fingerprint), "Changed" (tool name, field-level diff reusing `diffTools`'s existing `FieldChange[]` shape — the same `~ field: before -> after` lines `cli.ts`'s `changeLines` already renders, reformatted as a markdown table row per field), "Removed" (tool name). An unapproved identity renders as its own section stating the server could not be verified, counted as a change.

`runDiffCi`'s markdown is written to both stdout (so a non-CI run still sees it) and, when the `GITHUB_STEP_SUMMARY` environment variable is set and non-empty, appended to the file it names (plain `fs.appendFile`, matching the documented GitHub Actions contract: a step writes its own markdown to that path). No new CLI exit code: `--ci` reuses `diff`'s existing 0/1/2 contract (0 no differences, 1 differences or any unapproved/unreachable server, 2 bad input).

### `action/` composite action

```text
action/
  action.yml          # composite action: runs `node packages/gateway/bin/uninvited.mjs diff --ci`
  README.md           # least-privilege usage, example workflow
```

`action.yml` (composite, not JavaScript, to avoid a build step and a new npm dependency — Node 24 and the repo's own built `uninvited.mjs` are the only runtime needs):

```pascal
STRUCTURE action.yml
  name: "UnInvited change watch"
  description: "Fails CI when a tool definition or identity has drifted from uninvited.lock"
  inputs:
    config-path: { default: "uninvited.config.json" }
    working-directory: { default: "." }
  runs:
    using: "composite"
    steps:
      - run: pnpm install --frozen-lockfile    // shell: bash, working-directory: inputs.working-directory
      - run: node packages/gateway/bin/uninvited.mjs diff --ci --config ${{ inputs.config-path }}
END STRUCTURE
```

Documentation (`action/README.md`) states: least-privilege usage is `permissions: contents: read` (the action reads the repo-committed lockfile and connects outward; it writes nothing to the repo), upstream server header secrets are passed as `env:NAME` values already supported by `upstream.ts`'s `resolveHeaders` (set via the workflow's `env:` block from `secrets.*`, never inlined in `uninvited.config.json`), and the CI runner must be able to reach configured servers over the network or start them as local processes (for stdio servers, the runner needs the server's runtime installed — out of scope to automate). An example workflow in the README pins `actions/checkout` the same way `.github/workflows/ci.yml` does (commit SHA with a trailing version-tag comment), and nothing in the example pins a floating tag.

### Part 3: Public tracker

**`apps/dashboard-server/src/tracker/config.ts`**: reads the fixed server list at hosted-mode startup only (A6), following `loadServerConfig`'s `positiveInt`/`flag` validation style:

```pascal
STRUCTURE TrackerServerConfig
  alias: String
  url: String            // must pass createHostedPolicy().parseUrl at load time; a bad entry fails startup like a bad env var today
END STRUCTURE

FUNCTION loadTrackerConfig(env) -> {servers: List<TrackerServerConfig>, intervalMs: Integer, enabled: Boolean}
  raw <- env['TRACKER_SERVERS']   // JSON array of {alias, url}; unset or empty => servers = [], enabled = false
  intervalMs <- positiveInt(env, 'TRACKER_INTERVAL_MS', 3_600_000)
  enabled <- raw is non-empty    // "off by default unless the list is set", per the requirement
  RETURN {servers: parse(raw), intervalMs, enabled}
END FUNCTION
```

**`apps/dashboard-server/src/tracker/scheduler.ts`**: a `setInterval`-driven loop (same shape as `workspace-gateways.ts`'s `sweep()` being called by `main.ts` on a timer, not a new scheduling abstraction), connecting to each configured server through the hosted connector (A7), listing tools (`listAllTools`, already used by `upstream.ts`), computing each tool's fingerprint (`fingerprintTool`), and comparing the whole server's tool set to the last stored snapshot.

```pascal
FUNCTION pollOnce(servers, store, connector) -> Void
  FOR EACH server IN servers DO
    TRY
      tools <- listAllTools(connectVia(connector, server))
      snapshot <- tools.map(t => {name: t.name, fingerprint: fingerprintTool(t)}).sortBy(name)
      last <- store.lastSnapshot(server.alias)
      IF last IS undefined OR snapshot != last THEN
        diffEntries <- computeFieldDiffs(last, snapshot, tools)   // per added/changed/removed tool, reusing diffTools for "changed"
        store.appendHistory(server.alias, {atMs: now(), snapshot, diffEntries})
        store.trimHistory(server.alias, MAX_HISTORY_ROWS_PER_SERVER)
      // last = snapshot (no textual difference, including no difference): no history row appended
    CATCH e
      store.appendHistory(server.alias, {atMs: now(), unreachable: true, detail: reasonOnly(e)})  // never the raw error text, which could leak a URL-embedded detail
  END FOR
END FUNCTION
```

A fingerprint-identical snapshot never appends a row (the correctness property below). An unreachable server appends a row with `unreachable: true` so the timeline shows outages, but this does not count as a "fingerprint differs" change for the purposes of the change-count correctness property; it is a separate, explicitly-tagged kind of row.

### `/tracker` page and `/tracker.rss` (Part 3)

`apps/dashboard-server/src/tracker/routes.ts` adds two public, unauthenticated GET routes (no bearer, since this is intentionally public data about public servers, not workspace data — invariant 19 does not apply because there is no workspace here):

- `GET /tracker`: server-rendered static HTML (no React needed; follows `static.ts`'s existing plain-HTML-serving style) listing each configured server's alias and a reverse-chronological timeline of `TrackerHistoryRow`s, each change row showing added/removed tool names and changed tools' field-level diffs (same `~ field: before -> after` rendering `cli.ts` uses, as an HTML list).
- `GET /tracker.rss`: a hand-built RSS 2.0 XML feed (one `<item>` per history row across all servers, newest first, capped at the same row count used for the page), generated with manual string templating and XML-escaping (no new dependency; the existing codebase already hand-serializes JSON/lockfiles rather than pulling in a library for a simple, fully-specified format).

Both routes are added to `apps/dashboard-server/src/app.ts`'s route table only when `config.tracker.enabled` (mirrors how `hosted` routes are conditionally mounted today), so a deployment with an empty server list serves neither route's content beyond an empty-state page (never a 500, and the page states plainly that the list ships empty and that unauthenticated `tools/list` support per entry is unverified, per A6).

## Data Models

### Part 1: Webhook storage

Local mode: webhook definitions live in a new JSON file beside the lockfile (`<baseDir>/.uninvited/webhooks.json`), written with the same `writeLockAtomic`-style atomic rename used by `lockfile.ts` (reusing `writeLockAtomic`'s temp-file-then-rename logic via a small generic wrapper, not a copy of the function body). The secret is generated with `randomBytes(32)`, shown once in the CLI/console response, and stored on disk with the same file-permission tightening pattern the authority root key directory uses (invariant 6: owner-only `0600`/ACL).

Hosted mode: `WorkspaceData` (in `hosted/store.ts`) gains a `webhooks` member:

```pascal
INTERFACE WorkspaceData  // existing interface, new member
  webhooks: {
    list() -> Promise<List<WebhookDefinition>>
    put(def: WebhookDefinition) -> Promise<Void>     // secretSealed already sealed by the caller via hosted/crypto.ts seal()
    remove(id: String) -> Promise<Void>
  }
END INTERFACE
```

The SQLite store adds one `workspace_id`-first table (`webhooks(workspace_id, id, url, format, subscribed_types, secret_sealed, created_at_ms, disabled_at_ms, PRIMARY KEY (workspace_id, id))`), following the existing `registry`/`usage`/`revocations` table shape in `sqlite-store.ts`. The in-memory store adds the matching Map-based implementation, following `memory-store.ts`'s existing per-table Map pattern. Quota: `WS_MAX_WEBHOOKS` (default 10), enforced the same way `WS_MAX_SERVERS`/`WS_MAX_TOOLS` are enforced in `hosted/backend.ts`, raising `too_many`.

`secretSealed` uses `seal(keys, { purpose: 'webhook', workspaceId, label: webhookId }, secret)` from `hosted/crypto.ts`, the same AEAD envelope already used for header values and the root key, so a copied database yields no usable secret (invariant 20).

### Part 2: no new storage

`diff --ci` reads `uninvited.lock` and live tool listings; it writes only to stdout and, optionally, `$GITHUB_STEP_SUMMARY`. No new persistent data model.

### Part 3: Tracker history

New operator-level (not workspace-scoped, per A8) tables in the same SQLite file hosted mode already opens:

```pascal
STRUCTURE TrackerHistoryRow
  serverAlias: String
  seq: Integer                 // monotonic per alias, used for pagination and RSS "since"
  atMs: Integer
  kind: 'change' | 'unreachable'
  toolsAdded: List<String>
  toolsRemoved: List<String>
  toolsChanged: List<{name: String, diff: List<FieldChange>}>
END STRUCTURE
```

`MAX_HISTORY_ROWS_PER_SERVER` (default 200) bounds storage with the same trim-on-write pattern the `audit` table already uses in `sqlite-store.ts` (oldest rows deleted after insert, in the same transaction).

## Error Handling

### Part 1: Webhooks

| Scenario | Response |
|---|---|
| Webhook URL fails policy check (hosted or local) | `createWebhook`/console route returns `policy_denied` (hosted) matching existing `ConsoleError` codes; local CLI/console exits non-zero with the policy reason, never creating the webhook |
| Delivery endpoint times out or returns non-2xx | Counted as a failed attempt; retried per backoff; never surfaced to the caller of the tool call that triggered the event (delivery is fully decoupled from the call path, since `events.emit` is synchronous-subscriber but the dispatcher only enqueues) |
| Queue full | Oldest pending delivery for that webhook id is dropped; no exception, no crash |
| Secret cannot be sealed/opened (hosted) | Treated like any other `CryptoError`: the operation fails closed, same as header-value sealing failures today |
| A `tools/call` is in flight while webhooks are being delivered | No interaction: webhook delivery never blocks or is blocked by the decision path in `proxy.ts`/`decision.ts` |

### Part 2: GitHub Action and `diff --ci`

| Scenario | Response |
|---|---|
| A server is unreachable during `diff --ci` | Rendered as its own markdown section, `anyChange` forced true, exit 1 (never exit 0 on an unverifiable server) |
| `GITHUB_STEP_SUMMARY` unset (local run or non-GitHub CI) | Markdown still goes to stdout; the summary file write is skipped, not an error |
| Lockfile missing or corrupt | Same as today's `diff`/`status`: `LockError`/`BadInput`, exit 2 |
| A server in the config is not yet in the lockfile at all | Treated as "added" (every tool new), exit 1 |

### Part 3: Public tracker

| Scenario | Response |
|---|---|
| `TRACKER_SERVERS` entry fails the hosted URL policy at startup | Startup fails the same way a bad `UNINVITED_MASTER_KEY` fails startup today (`ConfigError` naming the variable) |
| A configured server is unreachable during a poll | History row with `kind: 'unreachable'`; next successful poll resumes normal change detection against the last known-good snapshot |
| Tracker disabled (empty list) | `/tracker` renders an empty-state page; `/tracker.rss` serves an empty, valid RSS feed (not 404), so a feed reader does not error |
| Two polls run concurrently (should not happen with one scheduler, but defensive) | `pollOnce` is idempotent to run per-alias sequentially within one call; the scheduler never starts a new `pollOnce` while a previous one is still running (a simple in-flight guard, same shape as `activeRuns` in `dashboard-server/app.ts`) |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Signature verification accepts only the exact signed payload within the window

For any secret, any payload bytes, and any timestamp within the replay window, `verifySignature` returns true for the signature `signPayload` produced for that exact secret, payload, and timestamp, and for any single-byte modification to the body, the timestamp string, or the secret, `verifySignature` returns false; for any timestamp outside the window (before or after), `verifySignature` returns false even with a correct signature.

**Validates: Requirements 1.1, 1.2, 1.3**

### Property 2: Webhook delivery never targets an SSRF-rejected address

For any webhook URL whose resolved address(es) would be rejected by the hosted SSRF policy's `classifyAddress`, and for any sequence of gateway events that would otherwise trigger a delivery, the dispatcher's underlying connector never issues an outbound request to that address; this holds identically whether the rejection comes from the URL's scheme/port/userinfo check or from DNS resolution.

**Validates: Requirements 1.4, 1.5**

### Property 3: Webhook payloads never carry secret-shaped data

For any `GatewayEvent` (including ones carrying a `CallContext` upstream in the call path) and any webhook configuration, the serialized `WebhookPayload` JSON contains none of: the event's original call arguments, any resolved header value, any token or invitation text, or the webhook's own secret — checked by asserting the serialized payload is exactly the field set in `WebhookPayload` and that none of a set of known-sensitive injected marker strings (a fake argument value, a fake header value, a fake token) ever appears in the serialized bytes.

**Validates: Requirements 1.6**

### Property 4: `diff --ci` exits non-zero if and only if the live tool set differs from the lockfile

For any lockfile and any live server tool set (generated with added, removed, changed, and unapproved-identity variations), `runDiffCi`'s exit code is 1 if and only if at least one server has an added tool, a removed tool, a changed tool (per `diffTools`), an unapproved identity, or is unreachable, and is 0 otherwise.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4**

### Property 5: Tracker history records a change if and only if the fingerprint set differs from the last stored snapshot, and history stays bounded

For any sequence of poll results (sorted tool-name/fingerprint pairs) fed to `pollOnce` for one server alias, a history row of kind `change` is appended on poll *n* if and only if poll *n*'s snapshot differs from the snapshot most recently stored for that alias (not merely from the immediately preceding poll, since an unreachable poll in between does not update the "last known" snapshot), and for any sequence of appends, the stored row count for that alias never exceeds `MAX_HISTORY_ROWS_PER_SERVER`.

**Validates: Requirements 3.1, 3.2, 3.3**

## Testing Strategy

### Unit Testing Approach

Example-based tests cover: webhook route wiring and `ConsoleError` codes, Slack/Discord payload shape for one representative event of each type, the composite action's `action.yml` shape (a static assertion test that parses the YAML and checks `runs.using`, `inputs`, and that no `uses:` step references a non-SHA-pinned tag), markdown rendering of one representative added/changed/removed case, `/tracker` and `/tracker.rss` rendering for zero servers and for one server with one history row, and the tracker config loader's validation errors (one example per rejected `TRACKER_SERVERS` shape).

### Property-Based Testing Approach

**Property Test Library**: fast-check 4, per `tech.md`/`testing.md` conventions (import from `vitest`, `FC_NUM_RUNS` via the shared setup file, titles `Property 1`–`Property 5`, comment `// Feature: change-watch, Property n: <title>`).

Properties 1–3 run in `packages/gateway/test/webhooks/*.property.test.ts`; Property 2 uses the existing `classifyAddress`/`testOnlyAllowAddress` seams from `hosted/ssrf.ts`/`hosted/test-support.ts` rather than real DNS, and injects a stub connector the same way `connector.test.ts` already does (per `tech.md`'s "tests on 127.0.0.1 with stub DNS, never the internet"). Property 4 runs in `packages/gateway/test/cli-diff-ci.property.test.ts`, generating random lockfiles and tool-definition sets with fast-check and reusing `diffTools`/`evaluateTool`/`evaluateIdentity` as the oracle. Property 5 runs in `apps/dashboard-server/test/tracker/history.property.test.ts`, generating random sequences of snapshots (including repeats and unreachable polls) against an in-memory tracker store.

### Integration Testing Approach

Webhook delivery end-to-end (local gateway emits a real `tool_quarantined` event over an in-memory `GatewayEvents`, dispatcher delivers to a `node:http` server bound to `127.0.0.1`, test asserts the received signature verifies) is an example/integration test, not a property test, because it is one wiring path, not a varying-input universal property. `diff --ci` against a real `uninvited.config.json` fixture and a stub upstream (1–2 examples) is likewise integration-style. The tracker scheduler against a `node:http` stub server with a stub DNS resolver (1–2 examples: one change, one no-change, one unreachable) is integration-style; the *property* that change detection is correct across arbitrary snapshots is Property 5 above, run against the pure `pollOnce`/diff logic with a fake store and fake connector, not against real sockets.

## Security Considerations

- Webhook secrets: generated with `randomBytes(32)`, shown once, sealed at rest in hosted mode (invariant 20), file-permission-protected in local mode (invariant 6's pattern). Never logged (invariant 5, 12, 13).
- Hosted webhook URLs and the tracker's public-server URLs both pass through `createHostedPolicy()`/`createHostedConnector()` unchanged, so SSRF protection, DNS pinning, and redirect rejection (invariant 18, security-invariants.md) are inherited rather than reimplemented, avoiding a second, possibly weaker, URL-checking code path.
- Local webhook URLs pass through the existing `defaultUpstreamPolicy()`; this does not add private-address blocklisting locally, consistent with the existing documented limitation for local remote upstreams (README "Remote (`http`) upstreams" section) — this design does not claim stronger SSRF protection locally than the rest of local mode already has.
- Gateway events delivered to webhooks carry no arguments or token text (invariant 13); this design's `WebhookPayload` is a strict subset of `GatewayEvent`'s already-minimal fields plus webhook/delivery identifiers, so no new leak surface is introduced beyond what the existing `/events` SSE stream already exposes.
- The tracker never accepts a user-submitted URL (A6); only the operator's own `TRACKER_SERVERS` environment configuration, read once at startup, is treated as a connection target, so it cannot be used as an SSRF vector by a visitor.
- The GitHub Action's documented usage (`permissions: contents: read`, secrets via `env:`) keeps the action from needing write access to the repository and keeps upstream credentials out of workflow YAML text, consistent with invariant 5 (no secrets in code or logs) and invariant 12 (header values never reach a log line).

## Dependencies

No new npm dependencies. Webhook delivery uses the existing `fetch`/`policedFetch` (local) and the hosted pinned connector's `fetch` (hosted); signing uses `node:crypto` (`createHmac`, `timingSafeEqual`, matching `hosted/crypto.ts`'s existing style); the tracker's RSS feed is hand-built XML text (no feed-generation library); the GitHub Action is a composite action (no JavaScript Action runtime, no `@actions/core` dependency).

## Non-goals

- No new `GatewayEventKind` for "approval pending" is added in this spec (A3); the webhook event-type list offered to users covers tool-changed, tool-quarantined, call-denied, and identity-changed only, derived from existing event kinds and reason codes.
- The tracker does not verify, in code, whether any configured public server actually permits unauthenticated `tools/list`; that is an operational fact about each entry the operator adds, stated as unverified in the UI and README (A6), not something this design's code claims to detect or guarantee.
- No multi-instance coordination for the tracker scheduler (one process, one timer, same single-process assumption hosted mode already makes, per `hosted-mode`'s A4).
- The GitHub Action does not start or manage long-running local servers for the user; it documents that CI must already be able to reach or start the configured servers, the same precondition `diff`/`status` have locally today.
