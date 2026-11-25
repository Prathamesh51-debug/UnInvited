# Design Document: engine-remote-rules

## Overview

This spec extends the gateway engine so later steps (a local console, npm packages, a hosted
multi-workspace console, human approval, change-watch webhooks, and per-task invitations in Kiro)
can reuse it without re-deriving its wire protocol. It adds a remote (`http`) upstream kind, an
HTTP front end for the gateway itself (`serve --http`), a typed event stream that both the audit
log and later consumers can subscribe to, richer invitation rules (argument constraints, a
time-of-day window, one-time use and call budgets), and revocation. Every new rule stays inside
the existing two-check model (identity pinning, then Biscuit authority) and the existing
narrowing-only contract: a child invitation can only remove what its parent allowed.

The remote upstream and the HTTP gateway endpoint are independent features that share one piece of
plumbing (a Streamable HTTP transport) in opposite directions: the gateway becomes an HTTP
*client* to talk to a remote tool server, and an HTTP *server* so a remote agent can talk to the
gateway. Reusing the same package (`@modelcontextprotocol/client` for the outbound side,
`@modelcontextprotocol/server` for the inbound side) keeps both paths on the transport the SDK
ships, so later steps that add a console or a hosted console talk to the same `/mcp` and `/events`
surface this spec defines.

## Architecture

```mermaid
graph TD
    AGENT["Agent (Kiro, stdio)"] -->|"stdio MCP"| GW
    REMOTE_AGENT["Remote agent / future console"] -->|"Streamable HTTP, Authorization: Bearer"| HTTPIN
    subgraph GW["uninvited gateway process"]
        HTTPIN["http-serve.ts: /mcp, /events"] --> PROXY
        PROXY["proxy.ts (unchanged core loop)"] --> DECIDE["decision.ts"]
        DECIDE --> IDCHK["pins.ts identity check"]
        DECIDE --> ACHK["authority-check.ts"]
        ACHK --> AUTHORITY["@uninvited/authority: authorize (existing) + new rule checks"]
        PROXY --> EVENTS["events.ts: GatewayEvents emitter"]
        EVENTS --> AUDIT["audit.ts (existing, now driven by events)"]
        EVENTS --> SSE["http-serve.ts /events SSE"]
        PROXY --> UPSTREAM["upstream.ts: connector"]
        UPSTREAM --> STDIOCONN["stdio connector (existing)"]
        UPSTREAM --> HTTPCONN["http connector (new): StreamableHTTPClientTransport"]
        HTTPCONN --> POLICY["upstream-policy.ts: UpstreamPolicy"]
    end
    HTTPCONN -->|"HTTPS (or HTTP for loopback)"| REMOTESRV["Remote MCP server"]
    ACHK --> USAGE["usage-store.ts: UsageStore (budgets, once)"]
    ACHK --> REVOKE["revocation-store.ts: RevocationStore"]
    CLI["cli.ts: invite/narrow/check/revoke (extended)"] --> AUTHORITY
    CLI --> REVOKE
```

New files in `packages/gateway/src/`: `http-serve.ts`, `upstream-policy.ts`, `events.ts`,
`usage-store.ts`, `revocation-store.ts`. Changed: `config.ts` (http upstream headers), `upstream.ts`
(http connector), `decision.ts` / `authority-check.ts` (usage and revocation wiring), `audit.ts`
(subscribes to `GatewayEvents` instead of being called directly), `proxy.ts` (emits events), `cli.ts`
(new flags and the `revoke` command), `serve.ts` (`--http` dispatch), `index.ts`. New files in
`packages/authority/src/`: the Datalog additions live inside `authority.ts` (argument and
time-window rules are still expressed as narrowing blocks, same as existing `narrow`); no new
authority package files are required. New demo server:
`packages/demo-servers/src/echo-http.ts` (an in-process HTTP MCP server for tests, see
"Testing Strategy"). `@uninvited/core` is unchanged.

## Components and Interfaces

### 1. Remote upstreams

`config.ts` already has `HttpServerConfig { alias, transport: 'http', url }` (used today only by
`serverIdentity`'s `remote` kind, not yet connectable). This spec adds headers and makes it
connectable:

```typescript
export interface HttpServerConfig {
  alias: string;
  transport: 'http';
  url: string;
  /** Values may be literal or `env:NAME`, resolved at connect time; never logged or put in events. */
  headers?: Record<string, string>;
}
```

`upstream-policy.ts` (new):

```typescript
export type PolicyReason =
  | 'scheme_denied' | 'userinfo_denied' | 'host_denied' | 'connect_timeout' | 'response_timeout' | 'response_too_large';

export interface UpstreamPolicy {
  /** Called before connecting. Rejects by throwing PolicyError(reason). */
  checkUrl(url: URL): void;
  readonly connectTimeoutMs: number;
  readonly responseTimeoutMs: number;
  readonly maxResponseBytes: number;
}

export class PolicyError extends Error {
  readonly reason: PolicyReason;
  constructor(reason: PolicyReason, message: string);
}

/** https only, plus http for loopback (127.0.0.1, ::1, localhost); no userinfo; 5s connect, 30s response, 8 MiB cap. */
export function defaultUpstreamPolicy(): UpstreamPolicy;
```

A hosted console (a later step) replaces `defaultUpstreamPolicy` with one that also blocks
link-local and private ranges (SSRF hardening out of scope here, which is why the interface is
exported instead of inlined).

`upstream.ts` gains an http branch in `UpstreamConnector`:

```typescript
export interface HttpUpstreamDeps {
  policy?: UpstreamPolicy;
  fetch?: typeof fetch;
}

/** stdio: unchanged. http: validates with UpstreamPolicy, resolves `env:NAME` headers, connects
 *  StreamableHTTPClientTransport with connect/response timeouts via an AbortSignal, and caps
 *  response body size by wrapping `fetch`. */
export function createDefaultConnector(deps?: HttpUpstreamDeps): UpstreamConnector;
```

`defaultConnector` stays exported as `createDefaultConnector()` for source compatibility; call
sites that only used the stdio path are unaffected because `defaultConnector(server, baseDir)` for
an `http` server previously threw `transport_unsupported` and now connects instead. Identity for an
http server reuses `serverIdentity({ kind: 'remote', url, toolFingerprints })` from `@uninvited/core`
(already implemented); `resolveIdentity` in `upstream.ts` gets an http branch that lists tools once
to compute `toolFingerprints`, matching the existing `remote_code_unpinned` caveat.

### 2. HTTP gateway endpoint (`http-serve.ts`, new)

```typescript
export interface HttpServeOptions {
  gateway: Gateway;                 // from createGateway, unchanged
  events: GatewayEvents;            // see below
  port: number;
  host: string;                     // default '127.0.0.1'
  allowedHosts?: readonly string[]; // required when host is not loopback
  getToken: (authorizationHeader: string | undefined) => string | undefined;
  session: (req: { headers: Headers }) => string | undefined;
  maxBodyBytes?: number;            // default 4 MiB, forwarded to WebStandardStreamableHTTPServerTransport
  rateLimit?: { windowMs: number; max: number }; // default 100 req / 10 s per IP
}

export interface HttpServeHandle {
  close(): Promise<void>;
  readonly port: number;
}

export function startHttpServe(opts: HttpServeOptions): Promise<HttpServeHandle>;
```

Implementation shape: one `node:http` server; its request handler bridges a Node
`IncomingMessage`/`ServerResponse` to a Web Standard `Request`/`Response` (headers and a body
`ReadableStream` in, status/headers/body stream out — Node 24's `http` module exposes both as Web
Streams-compatible), then:

1. Host/Origin check first (invariant 8): `validateHostHeader` / `hostHeaderValidationResponse` and
   `originValidationResponse` from `@modelcontextprotocol/server`, using `allowedHosts` (default
   `localhostAllowedHostnames()` when `host` is loopback) and the same list for Origin.
2. Per-IP rate limit (fixed window counter, in-memory) before any body is read; over the limit
   returns `429` with no body echo.
3. Path dispatch: `POST/GET/DELETE /mcp` goes to `WebStandardStreamableHTTPServerTransport.handleRequest`
   (one transport per `Server` from `createGateway`'s existing `connect`, stateless mode —
   `sessionIdGenerator: undefined` — because the invitation's own `session` claim is this
   feature's session binding, not the transport's). `GET /events` goes to the SSE handler (3).
   Anything else is `404`.
4. The invitation arrives as `Authorization: Bearer <token>`; `getToken` extracts it. The existing
   `setupAuthority`/`createAuthorityCheck` path is reused unchanged — `getToken` is swapped from
   reading `UNINVITED_TOKEN` to reading the header, so identical Datalog runs for both transports
   (this is what the cross-transport correctness property checks).
5. Body size limit comes from `maxRequestBodySize` on the transport (already a constructor option,
   verified in node_modules typings); the rate limit above is this spec's own addition since the
   SDK does not rate-limit.
6. No token appears in any `http-serve.ts` log line (invariant 7's sibling rule for this spec: no
   secrets in logs applies to invitations the same way).

**Session binding over HTTP (invariant 3, exact mechanism).** The transport's own
`mcp-session-id` is a connection-liveness concept the SDK manages; it is deliberately **not**
reused as the invitation's `session` claim, because a connection-level id does not survive a
reconnect the way a long-lived invitation should. Instead: `opts.session(req)` derives the bound
session the same way `setupAuthority` already does for stdio — from `UNINVITED_SESSION` when the
gateway process sets one, or from a fixed per-process random session when it does not — and that
value is passed as `AuthorityDeps.session` into `createAuthorityCheck`, exactly as stdio does today.
Both transports therefore bind to a session chosen by the *gateway process*, not by the client
request, so a token stolen off one HTTP connection cannot be replayed from a different one unless
the attacker also controls the process-level session value. This is the same guarantee stdio already
has; HTTP does not weaken it.

### 3. Event stream (`events.ts`, new)

```typescript
export type GatewayEventKind =
  | 'call_allowed' | 'call_denied' | 'tool_quarantined' | 'tool_list_changed'
  | 'upstream_connected' | 'upstream_failed' | 'invitation_used';

export interface GatewayEvent {
  kind: GatewayEventKind;
  ts: string;
  alias?: string;
  tool?: string;
  reason?: ReasonCode;   // from decision.ts; never a free-text message
}

export interface GatewayEvents {
  emit(e: GatewayEvent): void;
  subscribe(fn: (e: GatewayEvent) => void): () => void; // returns unsubscribe
}

/** In-process event bus. Bounded ring buffer (default 500) for late subscribers' replay via /events?since=. */
export function createGatewayEvents(bufferSize?: number): GatewayEvents;
```

`GatewayEvent` carries no `argsDigest`, no `detail`, no token text, and no field values — only
kind, timestamp, alias, tool name, and a `ReasonCode` enum member — so it can be shown to a remote
console without any audit-log-grade redaction logic duplicated there. `proxy.ts`'s existing `emit`
closure (currently calling `audit.write` directly) is changed to call `events.emit(...)` first;
`audit.ts` becomes a subscriber (`events.subscribe(e => sink.write(toAuditEvent(e, extra)))`) that
adds back the fields `GatewayEvent` intentionally omits (`argsDigest`, `diff`, `authority.blocks`)
from the same call site, so the audit log's content is unchanged while the event bus stays minimal.
`GatewayOptions` gains an optional `events?: GatewayEvents`, defaulting to a private
`createGatewayEvents()` instance that `http-serve.ts`'s `/events` handler reads from.

`/events` SSE: `GET`, same host/origin/auth checks as `/mcp`, writes `data: <JSON.stringify(event)>\n\n`
per event, a comment keep-alive every 15 s, and closes the stream (not the HTTP connection) past the
ring buffer's oldest retained event if a `?since=<ts>` replay request is older than the buffer holds.

### 4. Richer invitation rules

All four rule families are expressed the same way `narrow`'s existing resource-prefix and
fingerprint rules are: as additional Datalog facts plus a `check if` added as a new block, so
`InvitationError` codes and the narrowing-only guarantee (P1) extend without changing `authorize`'s
control flow. `authority.ts`'s `NarrowSpec` and `AuthzRequest` grow new optional fields:

```typescript
export interface ArgConstraint {
  arg: string;                 // argument name, same charset as config.ts resourceArg
  oneOf?: readonly string[];   // exact-value allow-list
  suffix?: string;             // normalized (lowercased) suffix match, e.g. "@example.com"
}

export interface NarrowSpec {
  // ...existing fields unchanged...
  argConstraints?: readonly ArgConstraint[];
  window?: { startMinute: number; endMinute: number }; // UTC minutes since midnight, 0..1439
  maxCalls?: number;        // adds a call-budget check; needs UsageStore at authorize time
  once?: boolean;           // sugar for maxCalls: 1
}

export interface AuthzRequest {
  // ...existing fields unchanged...
  /** Declared string arguments the call site validated came from the resource mapping or an
   *  explicit arg mapping; passed as bound Datalog parameters, never concatenated. */
  argValues?: Readonly<Record<string, string>>;
}
```

**Argument constraints.** `narrow --arg name=value` (repeatable, becomes `oneOf`) and
`--arg-suffix name=suffix` add `allow_arg({arg}, {value})` / `allow_arg_suffix({arg}, {suffix})`
facts plus `check if arg($a, $v), allow_arg($a, $v);` (and the suffix equivalent using Biscuit's
built-in `.ends_with`). `authority.ts` normalizes every `argValues` entry before it reaches Datalog:
lowercase the value when a suffix rule exists for that argument (so `Foo@Example.COM` matches
`@example.com`), and reject (return `request_invalid`) any value containing a NUL or C0/C1 control
character, mirroring `normalizeResource`'s own control-character rule. This closes the generated
counterexample class the correctness property below checks: a suffix match is a plain string
`.endsWith`, applied after normalization, so case changes and control-character padding cannot
bypass it, but the design does not claim Unicode confusable normalization (e.g. visually similar
non-ASCII look-alikes) — that is out of scope and stated as a limitation.

**Time-of-day window.** `--window HH:MM-HH:MM` (UTC) adds `check if time($t), $t % 86400 >= {start}, $t % 86400 < {end}`
when `start < end`, or the OR-split equivalent (`>= start OR < end`) when the window wraps past
midnight, expressed as two `check if` alternatives joined the way Biscuit's `or` inside one check
body already composes (a check passes if any one of its body alternatives holds), so one Datalog
`check` block still narrows (adding a check can only remove authority, never add it, independent of
how its body is written).

**Usage: once and call budgets.** Call-count state cannot live in Datalog (it is not a database),
so this is the one rule family that needs gateway-side state, keyed by the token's
**revocation id** (`Biscuit.getRevocationIdentifiers()`, the identifier of the token's *last*
block — i.e. the specific narrowed token presented, not its root — already available on
`Invitation.raw`, exposed as a new `Invitation.revocationId: string` field computed once in `wrap`):

```typescript
export interface UsageStore {
  /** Atomically increments and returns the new count; never exceeds Number.MAX_SAFE_INTEGER. */
  increment(revocationId: string): Promise<number>;
  reset(revocationId: string): Promise<void>; // test and CLI support only
}

export function createMemoryUsageStore(): UsageStore;
export function createFileUsageStore(dir: string): UsageStore; // one JSON file per revocation id under dir, atomic rename like lockfile.ts
```

`maxCalls`/`once` do not add a Datalog check (a budget needs read-then-compare-then-write, which
Datalog's `authorize` cannot do mid-authorization); instead `authority.ts`'s `narrow` records the
budget as a fact (`max_calls({n})`) that is inert for `authorize` itself but queryable, and
`createAuthorityCheck` in `gateway/src/authority-check.ts` runs a new step after a Biscuit `ALLOW`:
read `max_calls` via `AuthorizerBuilder`'s existing `query` support (already in the installed
typings — `Authorizer.query(rule)`/`queryWithLimits`) to see whether the token declares a budget,
and if so call `usageStore.increment(token.revocationId)`; a result exceeding the declared budget
flips the check's own verdict to `DENY` with reason `authority_denied` *after* the Biscuit verdict,
so the overall decision stays "both checks must ALLOW" and the budget cannot be bypassed by a
request that never reaches the gateway's usage step (there is only one call path). This keeps
`authorize()` itself pure and synchronous (as today) and keeps all I/O in the gateway package,
consistent with the existing split (authority package has no file or network I/O).

CLI additions (`cli.ts`): `invite`/`narrow` gain `--arg name=value` (repeatable → `oneOf`),
`--arg-suffix name=suffix` (repeatable), `--window HH:MM-HH:MM`, `--max-calls N`, `--once`
(mutually exclusive with `--max-calls`). `check` gains `--arg name=value` (repeatable, builds
`argValues`); `check` never touches a `UsageStore` (it is a stateless preview, documented as a
limitation: `check` cannot predict a budget's remaining count).

### 5. Revocation

```typescript
// packages/authority/src/ or packages/gateway/src/revocation-store.ts (gateway-side, no Biscuit import needed)
export interface RevocationStore {
  revoke(revocationId: string): Promise<void>;
  isRevoked(revocationId: string): Promise<boolean>;
}

export function createMemoryRevocationStore(): RevocationStore;
export function createFileRevocationStore(dir: string): RevocationStore; // one file of newline-separated ids, append-only + an in-memory Set rebuilt on load
```

`createAuthorityCheck` checks `revocationStore.isRevoked(token.revocationId)` before calling
`authority.authorize`, denying with reason `token_invalid` on a hit (reusing the existing reason
code rather than adding one, since both mean "this token text is unusable"). `uninvited revoke
<token|revocation-id>` (`cli.ts`): if the argument parses as a token, `authority.parse` then
`Invitation.revocationId`; otherwise it must match `^[0-9a-f]{64}$` and is used directly. Exit codes
follow the existing `invite`/`narrow`/`check` convention (0 success, 2 bad input, 3 key-store
error — `revoke` needs `root.pub` to validate a token argument the same way `check` does).

## Data Models

```typescript
// config.ts addition
export interface HttpServerConfig {
  alias: string;
  transport: 'http';
  url: string;
  headers?: Record<string, string>; // value `env:NAME` resolved at connect; never logged
}

// uninvited.config.json addition (new top-level, optional)
export interface GatewayConfig {
  // ...existing fields...
  usageDir?: string;       // default '.uninvited/usage'
  revocationDir?: string;  // default '.uninvited' (holds revoked.txt)
}
```

Both new paths resolve against `baseDir` the same way `lockfile`/`auditLog` already do in
`parseConfig`. Their default values keep `.uninvited/` as the single git-ignored state directory
(matching the existing audit log and the write-guard's own `.uninvited/` convention).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a
system — a formal statement about what the system should do.*

### Property 1: Richer narrowing never widens

For any invitation and any chain of 1 to 4 `narrow` calls using any mix of the existing restriction
fields and the new ones (argument constraints, a window, a call budget or one-time use), and for
any request built from the same small universe of tools, prefixes, argument names/values, and
times used elsewhere in the authority test suite: if a descendant invitation's `authorize` call
(ignoring usage-store state, i.e. budget always available) returns `ALLOW` for that request, every
ancestor's `authorize` call for the same request also returns `ALLOW`.

**Validates: Requirements 6.1, 6.2, 7.1, 7.2, 8.1, 8.2**

### Property 2: Argument constraints reject every hostile value and cannot be bypassed by case or padding

For any argument name, any declared suffix rule for that argument, and any generated string
containing a NUL or C0/C1 control character, `authority.ts`'s argument normalization rejects the
value (`request_invalid`) before Datalog ever sees it. Separately, for any suffix rule and any
generated value that matches the suffix only after lowercasing, or only after trimming a generated
run of control characters that normalization already strips, the pre-normalization value is denied
and the post-normalization value is allowed exactly when the plain `.endsWith` holds on the
normalized string — i.e. normalization is idempotent and determines the outcome, with no path that
skips it. (Covers ASCII case and NUL/control-character padding only; non-ASCII confusable
characters are not covered and are stated as a limitation.)

**Validates: Requirements 6.2, 6.3, 6.4**

### Property 3: Call budgets admit at most the declared maximum

For any declared call budget K (1 to 20) and any N (0 to 40) concurrent `authorize`-then-usage
checks issued against the same revocation id through a single `UsageStore` (memory and file
implementations both), the number of checks whose combined verdict is `ALLOW` is at most K, and
the (K+1)th and later calls, in whatever order their increments resolve, are `DENY`.

**Validates: Requirements 8.1, 8.2, 8.3, 8.4**

### Property 4: Revocation is permanent and total

For any invitation (root or narrowed) and any sequence of calls that would otherwise `ALLOW`, once
its revocation id is passed to `RevocationStore.revoke`, every subsequent `authorize`-and-revocation
check for that same invitation, through either the stdio or the HTTP code path, returns `DENY`, for
both the memory and file store implementations and across a store reload (file implementation
only).

**Validates: Requirements 9.1, 9.2, 9.3, 9.4**

### Property 5: Transport parity

For any sequence of `tools/list` and `tools/call` operations, any config, lock file, and invitation
state, and any identical sequence of requests issued once over an in-process stdio-equivalent
transport and once over the HTTP transport's handler function (bypassing the socket, calling
`handleRequest` directly with constructed `Request` objects — no real network call in the test),
the two transports produce the same sequence of verdicts and the same sequence of `GatewayEvent`
kinds and reasons.

**Validates: Requirements 2.6, 4.1, 4.6, 9.4**

### Property 6: Events never carry secrets

For any sequence of gateway operations including calls with arbitrary string arguments and a valid
invitation, no `GatewayEvent` emitted during the sequence contains the invitation's serialized
token text as a substring of any string-valued field, and no event has a field holding a call
argument's value (only `alias`, `tool`, `kind`, `ts`, and a `ReasonCode` enum member are ever
present).

**Validates: Requirements 5.4, 5.5**

## Error Handling

- **Remote upstream URL rejected by policy** (`scheme_denied`, `userinfo_denied`, `host_denied`):
  treated exactly like today's `identity_error` — the server is logged as denied at `start()` and
  never connects; no stack trace or raw URL credential reaches logs.
- **Remote upstream connect/response timeout or oversized response**: surfaces as the existing
  `upstream_unavailable` reason code; no new reason code needed, matching how a crashed stdio
  child is already reported.
- **HTTP request with disallowed Host/Origin**: `403`/`400` per the SDK helpers, before any
  JSON-RPC parsing; no gateway event is emitted for a rejection this early (there is no call to
  attribute it to), matching invariant 8's intent that this is a transport-level defense.
  the HTTP request and JSON-RPC error codes are whatever the SDK's handler already returns for a
  malformed body.
- **Usage store unavailable (file I/O failure)**: fails closed — a budgeted token whose increment
  cannot be durably recorded is denied (`authority_denied`), the same fail-closed stance the
  existing lock-file read failure takes.
- **Revocation store unavailable**: fails closed the same way — if `isRevoked` cannot be
  determined, the call is denied, never allowed by default.
- **Malformed `--window`, `--arg`, `--arg-suffix` CLI input**: `BadInput`, exit 2, matching the
  existing CLI error convention; no partial key-store or usage-store writes happen before
  validation, following the existing `invite`/`narrow` pattern of validating before touching the
  key store.

## Testing Strategy

### Unit tests

Cover one example per new `PolicyReason`, per new `InvitationError`/`ReasonCode` path, the CLI flag
parsing for `--arg`, `--arg-suffix`, `--window`, `--max-calls`, `--once`, `revoke` with a token and
with a bare revocation id, the host/origin rejection responses, and the SSE framing (one event,
keep-alive comment, buffer-exhausted replay).

### Property-based testing

Properties 1 to 6 above, using fast-check as the existing suite does (`fc.assert(fc.property(...))`
or `fc.asyncProperty` for the usage-store and transport-parity properties), tagged `Property 1`
through `Property 6` with the `// Feature: engine-remote-rules, Property n: <title>` comment, each
in its own `*.property.test.ts` file near the code it tests, respecting the existing `testing.md`
generator rules (hostile segments only through the normalizer; `Safe_Segment` elsewhere).

### Integration testing

No test reaches the real internet. The in-process HTTP upstream for remote-connector and
transport-parity tests is a new `packages/demo-servers/src/echo-http.ts`: an `McpServer` (same
shape as `crypt-files.ts`) bound to `127.0.0.1:0` (OS-assigned port) via
`WebStandardStreamableHTTPServerTransport` and Node's own `http.createServer`, started in a test's
`beforeEach` and closed in `afterEach`. The gateway's own `startHttpServe` is tested the same way:
bind to port 0, read back the assigned port, issue real `fetch` calls to `127.0.0.1`.

## Security Considerations

- Upstream URL policy (`UpstreamPolicy`) is this spec's SSRF boundary for remote upstreams; it is
  intentionally conservative (loopback-only `http:`, no userinfo) because a general private-range
  blocklist is deferred to the hosted-console step, which runs in an environment where "loopback"
  has a different threat model.
- `headers` values that reference `env:NAME` are resolved at connect time only and never appear in
  `GatewayConfig` after parsing, in audit events, or in `GatewayEvent`.
- The HTTP gateway endpoint inherits invariant 8 (loopback default, `ALLOWED_HOSTS` mandatory off
  loopback, Host/Origin validated) directly from the SDK helpers rather than reimplementing header
  parsing.
- Argument constraints and the time window are expressed as Biscuit checks using
  `addCodeWithParameters`, so request-supplied strings reach Datalog only as bound parameters
  (invariant 10); no argument value is ever spliced into constant Datalog text.
- Revocation and usage state are local files under `.uninvited/`, covered by the same
  no-secrets-in-logs expectation as the audit log and lock file; neither file stores token text,
  only revocation ids (which are public once a token is shared, so they carry no confidentiality
  requirement beyond integrity of the local file).

## Dependencies

No new npm dependency. `@modelcontextprotocol/server`'s `WebStandardStreamableHTTPServerTransport`,
`validateHostHeader`/`hostHeaderValidationResponse`, `originValidationResponse`, and
`localhostAllowedHostnames` and `@modelcontextprotocol/client`'s `StreamableHTTPClientTransport`
are already present at 2.4.0 (verified against the installed `.d.mts` files in
`node_modules/@modelcontextprotocol/{server,client}/dist`); only new import lines are added. Node's
built-in `http`, `crypto`, and `fs/promises` cover the rate limiter, revocation id handling, and the
file-backed stores. `Authorizer.query`/`AuthorizerBuilder` support for reading declared facts after
a successful authorization is already in the installed Biscuit typings (`biscuit.d.ts`).
