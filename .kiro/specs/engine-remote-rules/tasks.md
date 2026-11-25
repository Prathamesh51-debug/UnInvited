# Implementation Plan: engine-remote-rules

## Overview

Add a connectable `http` upstream kind, an HTTP front end for the gateway (`serve --http`), a typed
`GatewayEvents` bus that the audit log and `/events` both consume, richer invitation narrowing
(argument constraints, a UTC time window, call budgets and one-time use), and revocation. No task
mentions a day, a deadline, or a schedule. Run every `pnpm` command after
`$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import `describe`, `it`, `expect` from `vitest`, use
the `.js` suffix on relative imports, and tag property tests `Property 1` through `Property 6` with
the `// Feature: engine-remote-rules, Property n: <title>` comment above each test, per
`testing.md`. Never pass `numRuns`. No test reaches the real internet; the in-process HTTP upstream
and the gateway's own HTTP endpoint are both tested by binding `127.0.0.1:0` and reading back the
assigned port. Commits happen only in the checkpoint task; stage by explicit path, never `git add
-A` or `git add .`, and never push without being asked. No task in this plan is marked optional.

## Tasks

- [x] 1. Upstream policy and config
  - [x] 1.1 Add `UpstreamPolicy` and the `http` config shape
    - `packages/gateway/src/upstream-policy.ts`: `PolicyReason`, `PolicyError`, `UpstreamPolicy`
      interface, `defaultUpstreamPolicy()` (https always; `http` only for loopback hosts
      `127.0.0.1`, `::1`, `localhost`; reject any URL with userinfo; default connect timeout 5000 ms,
      response timeout 30000 ms, max response bytes 8 MiB).
    - `packages/gateway/src/config.ts`: add `headers?: Record<string, string>` to `HttpServerConfig`
      and its zod schema (`z.record(z.string(), z.string()).optional()`, same key/value shape as
      `env` on `StdioServerConfig`); add optional `usageDir` and `revocationDir` to `GatewayConfig`
      and `configSchema`, resolved against `baseDir` in `parseConfig` the same way `lockfile` and
      `auditLog` already are, defaulting to `.uninvited/usage` and `.uninvited` (the file is `<revocationDir>/revoked.txt`).
    - `test/upstream-policy.test.ts`: one example per `PolicyReason`; an accepted `https://` URL; an
      accepted loopback `http://127.0.0.1` and `http://localhost`; a rejected non-loopback
      `http://example.com`; a rejected `https://user:pass@host/`.
    - `test/config.test.ts` additions: `headers` round-trips through `parseConfig`; `usageDir` and
      `revocationDir` resolve against `baseDir` and default correctly when absent.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/upstream-policy.test.ts test/config.test.ts`
    - _Requirements: 1.1, 1.2, 3.1, 3.2, 3.3, 3.4_

- [x] 2. Remote connector and in-process HTTP test upstream
  - [x] 2.1 Echo HTTP demo server for tests
    - `packages/demo-servers/src/echo-http.ts`: `createEchoHttpServer()` returning an `McpServer`
      (one `echo` tool, `{ text: z.string() }` input, returns the text) plus a `listen()` helper that
      binds `WebStandardStreamableHTTPServerTransport` to a `node:http` server on `127.0.0.1:0` and
      resolves the assigned port; a `close()` to tear both down.
    - `packages/demo-servers/src/index.ts`: export the new server and its options type.
    - Proof: `pnpm --filter @uninvited/demo-servers exec tsc --noEmit -p tsconfig.json`
    - _Requirements: 2.1_

  - [x] 2.2 `http` branch of the upstream connector and remote identity
    - `packages/gateway/src/upstream.ts`: `createDefaultConnector(deps?)` with an http branch using
      `StreamableHTTPClientTransport`, resolving `env:NAME` header values, applying
      `UpstreamPolicy.checkUrl` before connecting, and enforcing the connect timeout via an
      `AbortSignal` and the response size cap via a wrapped `fetch`; keep `defaultConnector` exported
      as the default-policy instance for source compatibility. Extend `resolveIdentity` with an http
      branch that lists tools once and calls `serverIdentity({ kind: 'remote', url, toolFingerprints })`.
    - `test/upstream.test.ts` additions: connecting to the echo HTTP server from task 2.1 lists and
      calls `echo` successfully; a URL rejected by the policy never attempts a connection
      (`PolicyError` surfaces as `upstream_unavailable` through `resolveIdentity`/the connector); an
      `env:NAME` header with no matching environment variable fails the connection; a server that
      never responds within the connect timeout is reported unavailable; a response over the size
      cap is discarded and the call fails.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/upstream.test.ts`
    - _Requirements: 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 2.4, 2.5_

- [x] 3. Gateway event bus
  - [x] 3.1 `GatewayEvents` and audit integration
    - `packages/gateway/src/events.ts`: `GatewayEventKind`, `GatewayEvent`, `GatewayEvents`,
      `createGatewayEvents(bufferSize?)` (bounded ring buffer, default 500, `subscribe` returns an
      unsubscribe function, a late subscriber can read the buffered history).
    - `packages/gateway/src/proxy.ts`: add an optional `events?: GatewayEvents` to `GatewayOptions`
      (default a private instance); change the internal `emit` closure to call `events.emit(...)`
      with the minimal `GatewayEvent` shape, then keep existing audit-event construction as a
      subscriber registered in `createGateway` that adds back `argsDigest`/`diff`/`authority.blocks`
      from the same call site and writes through the existing `AuditSink`.
    - `test/events.test.ts`: subscribing before and after emission; buffer bound and oldest-entry
      eviction; unsubscribe stops delivery.
    - `test/audit.test.ts` additions (existing file): audit output is unchanged in content and
      ordering now that it is driven through `GatewayEvents`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/events.test.ts test/audit.test.ts`
    - _Requirements: 5.1, 5.2, 5.3_

  - [x] 3.2 Property test: events never carry secrets
    - `test/events.property.test.ts`: generate call sequences with arbitrary string arguments and a
      valid invitation; assert no emitted `GatewayEvent` field contains the serialized token text or
      an argument value.
    - **Property 6: Events never carry secrets**
    - **Validates: Requirements 5.4, 5.5**
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/events.property.test.ts`

- [x] 4. Usage and revocation stores
  - [x] 4.1 `UsageStore` (memory and file)
    - `packages/gateway/src/usage-store.ts`: `UsageStore`, `createMemoryUsageStore()`,
      `createFileUsageStore(dir)` (one JSON file per revocation id, atomic rename like
      `lockfile.ts`'s `writeLockAtomic`, `increment` reads-modifies-writes atomically per id).
    - `test/usage-store.test.ts`: increment returns 1, 2, 3, ...; `reset` returns to 0; the file
      implementation persists across a fresh `createFileUsageStore(dir)` on the same directory; a
      missing directory is created.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/usage-store.test.ts`
    - _Requirements: 8.5_

  - [x] 4.2 `RevocationStore` (memory and file)
    - `packages/gateway/src/revocation-store.ts`: `RevocationStore`, `createMemoryRevocationStore()`,
      `createFileRevocationStore(dir)` (append-only newline-separated id file plus an in-memory
      `Set` rebuilt from the file on construction).
    - `test/revocation-store.test.ts`: revoke then `isRevoked` true; an unrevoked id is false; the
      file implementation rebuilds its `Set` correctly when reconstructed over an existing file; a
      missing file behaves as empty.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/revocation-store.test.ts`
    - _Requirements: 9.5_

  - [x] 4.3 Property test: call budgets admit at most the declared maximum
    - `test/usage-store.property.test.ts`: generate a budget K and a concurrency N, run N
      `increment` calls against one revocation id through both store implementations, assert at
      most K results are at or under the budget.
    - **Property 3: Call budgets admit at most the declared maximum**
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.4**
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/usage-store.property.test.ts`

- [x] 5. Checkpoint: verify engine plumbing
  - [x] 5.1 Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm test` and `pnpm -r typecheck`.

- [x] 6. Authority: argument constraints, time window, and the revocation id field
  - [x] 6.1 Extend `authority.ts` with `ArgConstraint`, `window`, `maxCalls`/`once`, and `argValues`
    - `packages/authority/src/authority.ts`: add `ArgConstraint`, extend `NarrowSpec` with
      `argConstraints`, `window`, `maxCalls`, `once`; extend `AuthzRequest` with `argValues`; extend
      `Invitation` with a `revocationId: string` field computed once in `wrap` from
      `raw.getRevocationIdentifiers()`'s last entry. In `narrow`, emit `allow_arg`/`allow_arg_suffix`
      facts and their `check if` for `argConstraints` (normalizing: lowercase a value only when a
      suffix rule applies to that argument; reject building the token if a declared `oneOf`/`suffix`
      value itself contains a NUL or control character); emit the UTC-minutes `check if` for
      `window` (midnight-wrap as an OR of two bounds); emit a `max_calls({n})` fact for `maxCalls`
      (and `once` as `maxCalls: 1`), inert for `authorize` but queryable. In `authorize`, validate and
      normalize `argValues` the same way (reject NUL/control characters as `request_invalid`; lower
      case any value whose argument name has a suffix rule... normalization is applied uniformly to
      every declared argument, not conditionally, so the same request always normalizes the same
      way) and bind each as `arg($name, $value)` facts before calling `authorizeWithLimits`.
    - `test/authority.test.ts` additions: one example per new `InvitationError` path from building a
      hostile `oneOf`/`suffix`; `authorize` examples for an allowed and a denied exact-value match, an
      allowed and a denied suffix match (including a case-only mismatch that is allowed after
      normalization), an allowed and a denied window (including a midnight-spanning window), and a
      control-character `argValues` entry denied as `request_invalid`; `Invitation.revocationId` is a
      64-character hex string and differs between a root token and each of its narrowings.
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/authority.test.ts`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 7.1, 7.2, 8.1, 8.2_

  - [x] 6.2 Property tests: narrowing never widens, argument normalization
    - `test/authority.property.test.ts` additions (or a new `test/narrow-rules.property.test.ts`):
      extend the existing narrowing-chain generator with the new rule fields; add the
      control-character and case/suffix normalization property.
    - **Property 1: Richer narrowing never widens**
    - **Validates: Requirements 6.1, 6.2, 7.1, 7.2, 8.1, 8.2**
    - **Property 2: Argument constraints reject every hostile value and cannot be bypassed by case or padding**
    - **Validates: Requirements 6.2, 6.3, 6.4**
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/authority.property.test.ts test/narrow-rules.property.test.ts`

- [x] 7. Gateway authority check: usage and revocation wiring
  - [x] 7.1 Query declared budgets and enforce usage and revocation in `authority-check.ts`
    - `packages/gateway/src/authority-check.ts`: extend `AuthorityDeps` with `usageStore?:
      UsageStore` and `revocationStore?: RevocationStore`. Before calling `authority.authorize`,
      check `revocationStore.isRevoked(token.revocationId)` and deny on a hit or on a store error
      (fail closed); after a Biscuit `ALLOW`, query the token's declared `max_calls` fact (via the
      authorizer's own query support) and, if present, call `usageStore.increment(token.revocationId)`,
      flipping the result to `DENY` when the new count exceeds the declared budget or the store
      errors (fail closed).
    - `packages/gateway/src/serve.ts`: wire default `createMemoryUsageStore()`/
      `createMemoryRevocationStore()` (or file-backed, from `config.usageDir`/`revocationDir`) into
      `setupAuthority`.
    - `test/authority-check.test.ts` additions: a revoked token is denied even when Biscuit alone
      would allow; a token with a budget is denied once its budget is exhausted; a usage-store or
      revocation-store error denies the call.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/authority-check.test.ts`
    - _Requirements: 8.3, 8.4, 9.3, 9.6_

  - [x] 7.2 Property test: revocation is permanent and total
    - `test/revocation.property.test.ts`: generate a narrowing chain and a call sequence, revoke the
      resulting token's revocation id partway through, assert every check after the revocation
      denies, for both store implementations and across a file-store reload.
    - **Property 4: Revocation is permanent and total**
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.4**
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/revocation.property.test.ts`

- [x] 8. HTTP gateway endpoint
  - [x] 8.1 `http-serve.ts`: bridge, host/origin checks, rate limit, `/mcp`
    - `packages/gateway/src/http-serve.ts`: `HttpServeOptions`, `HttpServeHandle`,
      `startHttpServe(opts)`. One `node:http` server; a request handler that builds a Web Standard
      `Request` from the incoming Node request and writes a `Response` back; host/Origin validation
      first using `validateHostHeader`/`hostHeaderValidationResponse`/`originValidationResponse`/
      `localhostAllowedHostnames` from `@modelcontextprotocol/server`; a fixed-window per-IP rate
      limiter before any body read; `POST`/`GET`/`DELETE /mcp` routed to one stateless
      `WebStandardStreamableHTTPServerTransport` per request (`sessionIdGenerator: undefined`,
      `maxRequestBodySize` from `opts.maxBodyBytes`) connected to the `Gateway`'s existing `connect`;
      everything else `404`. `getToken` reads `Authorization: Bearer`; `session` returns the fixed
      per-process session value used by `setupAuthority`, not the transport's own session id.
    - `test/http-serve.test.ts`: bind to port 0 and read back the port; a `tools/list` and a
      `tools/call` over real `fetch` to `127.0.0.1` succeed with a valid bearer token; a missing
      token denies with the same reason stdio would give; a disallowed `Host` or `Origin` is
      rejected before reaching the proxy; a body over the configured limit is rejected; a client
      issuing more than the configured rate limit's requests gets `429`; starting on a non-loopback
      host without `ALLOWED_HOSTS` refuses to start.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/http-serve.test.ts`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10_

  - [x] 8.2 `/events` SSE endpoint
    - `packages/gateway/src/http-serve.ts` additions: `GET /events` behind the same host/Origin
      checks, streaming `GatewayEvent`s as `text/event-stream`, a periodic keep-alive comment, and a
      bounded replay window via `?since=`.
    - `test/http-serve.test.ts` additions: a connected `/events` client receives an event emitted
      after connection; a keep-alive comment arrives within the configured interval; a `?since=`
      value older than the retained buffer still returns a usable (possibly truncated) stream rather
      than hanging; `/events` is rejected by the same Host/Origin checks as `/mcp`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/http-serve.test.ts`
    - _Requirements: 5.6, 5.7_

  - [x] 8.3 Wire `serve --http` into the CLI
    - `packages/gateway/src/serve.ts`: extend `parseServeArgs` with `--http`, `--port`, `--host`;
      when `--http` is present, call `startHttpServe` instead of connecting a
      `StdioServerTransport`, passing the usage/revocation stores from task 7.1 and reading
      `ALLOWED_HOSTS` from the environment.
    - `test/serve-args.test.ts` additions: parsing `--http [--port N] [--host H]`; an invalid port or
      an unknown flag is a usage error.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/serve-args.test.ts`
    - _Requirements: 4.1, 4.2, 4.3_

  - [x] 8.4 Property test: transport parity
    - `test/transport-parity.property.test.ts`: generate a sequence of `tools/list`/`tools/call`
      operations and run it once against an in-process `Gateway` connected over `InMemoryTransport`
      and once by calling the `/mcp` `handleRequest` function directly with constructed `Request`
      objects (no socket); assert identical verdict and event-kind/reason sequences.
    - **Property 5: Transport parity**
    - **Validates: Requirements 2.6, 4.1, 4.6, 9.4**
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/transport-parity.property.test.ts`

- [x] 9. CLI: new narrowing flags and `revoke`
  - [x] 9.1 `--arg`, `--arg-suffix`, `--window`, `--max-calls`, `--once` on `invite`/`narrow`/`check`
    - `packages/gateway/src/cli.ts`: parse the new flags into `ArgConstraint[]`, a `window`, and
      `maxCalls`/`once` (mutually exclusive, usage error if both given), threading them into
      `authority.invite`/`narrow`; parse `--arg` on `check` into `argValues` passed to
      `authority.authorize`.
    - `test/cli-authority.test.ts` additions: each new flag round-trips into an `ALLOW`/`DENY` via
      `check`; `--max-calls` with `--once` is a usage error (exit 2); a malformed `--window` is a
      usage error without touching the key store.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/cli-authority.test.ts`
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8_

  - [x] 9.2 `uninvited revoke`
    - `packages/gateway/src/cli.ts`: add the `revoke` command (`<token|revocation-id>
      [--key-dir <path>]`), accepting either a parseable token (via `authority.parse` and its
      `revocationId`) or a bare 64-character hex id; writes through a `RevocationStore` constructed
      over the configured `revocationDir`.
    - `test/cli-authority.test.ts` additions: `revoke` with a token then a `check` against it denies;
      `revoke` with a bare revocation id has the same effect; an invalid argument is a usage error.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/cli-authority.test.ts`
    - _Requirements: 9.1, 9.2_

- [x] 10. Documentation and steering updates
  - [x] 10.1 README, tech.md, security-invariants.md, product.md
    - `README.md`: sections for remote (`http`) upstreams, `serve --http`, the new `invite`/`narrow`
      flags, and `revoke`.
    - `.kiro/steering/tech.md`: import paths for `WebStandardStreamableHTTPServerTransport`,
      `StreamableHTTPClientTransport`, `validateHostHeader`/`originValidationResponse`/
      `localhostAllowedHostnames`; repository layout entries for the new gateway and demo-server
      files.
    - `.kiro/steering/security-invariants.md`: add the upstream URL policy rule, a rule that header
      secrets are never logged, and a rule that Gateway_Events carry no secrets.
    - `.kiro/steering/product.md`: glossary entries for Upstream_Policy, Gateway_Event, Usage_Store,
      Revocation_Store, Argument_Constraint, and Window.
    - `test/docs.test.ts` additions, if the existing file checks README/steering content
      mechanically: extend to cover the new sections named above.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/docs.test.ts` (if applicable),
      otherwise a manual read-through.
    - _Requirements: all (documentation only, no new acceptance criteria)_

- [ ] 11. Final checkpoint
  - [-] 11.1 Checkpoint: verify and commit
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - Run `git status --short`; stage by explicit path, one `git add` and one `git commit` per step,
      never `git add -A` or `git add .`. Commit separately, in this order: `docs(spec): add
      engine-remote-rules spec` (`.kiro/specs/engine-remote-rules/`); `docs(kiro): lift feature
      freeze for engine-remote-rules` (`docs/freeze.md`); `feat(gateway): add upstream policy and
      http config fields`; `feat(gateway): connect http upstreams`; `feat(gateway): add gateway
      event bus`; `feat(gateway): add usage and revocation stores`; `feat(authority): add argument,
      window, and budget narrowing rules`; `feat(gateway): enforce usage and revocation in the
      authority check`; `feat(gateway): add the http gateway endpoint`; `feat(gateway): add cli
      support for new narrowing rules and revoke`; `docs(steering): record remote upstreams and the
      http endpoint`. Never push unless asked.
    - _Requirements: all_

## Notes

- No task in this plan is optional; every sub-task, including property tests, is implemented.
- Single owners to avoid wave collisions: `authority.ts` is 6.1; `authority-check.ts` is 7.1;
  `http-serve.ts` is 8.1/8.2; `serve.ts` is 8.3; `cli.ts` is 9.1/9.2.
- Tasks 6 and 7 depend on the usage and revocation store interfaces from task 4, but not on the
  event bus (task 3) or the HTTP endpoint (task 8); task 8 depends on both 3 (events) and 7 (usage
  and revocation wiring) because `serve --http` wires all three together.
- `check` never consults a `UsageStore`; this is a stated limitation, not a defect, repeated from
  the design's non-functional notes.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1", "4.1", "4.2"] },
    { "id": 1, "tasks": ["2.2", "3.2", "4.3", "6.1"] },
    { "id": 2, "tasks": ["6.2", "7.1"] },
    { "id": 3, "tasks": ["7.2", "8.1"] },
    { "id": 4, "tasks": ["8.2"] },
    { "id": 5, "tasks": ["8.3"] },
    { "id": 6, "tasks": ["8.4", "9.1"] },
    { "id": 7, "tasks": ["9.2"] },
    { "id": 8, "tasks": ["10.1"] }
  ]
}
```
