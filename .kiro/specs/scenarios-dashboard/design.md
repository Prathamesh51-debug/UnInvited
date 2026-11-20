# Design Document: scenarios-dashboard

## Overview

This spec adds the visible half of UnInvited (roadmap Tasks 8 and 9, Milestone M3):

1. `@uninvited/scenarios`: three scripted agents (A, B, C) delegate and narrow one invitation across five scenarios through real in-process gateways, returning a typed trace, with a dev CLI.
2. `@uninvited/dashboard-server`: a dependency-free `node:http` server with one isolated sandbox per visitor, named scenarios only, SSE events, and the built frontend.
3. `@uninvited/dashboard`: a Vite, React, and TypeScript page with a launcher, a live event log, and a reset button. Theme, graph, token inspector, and diff view are roadmap Task 10.
4. A Dockerfile, `docs/deploy.md`, and a CI job that builds the image. Nothing is deployed.

Notation is TypeScript. Gateway, authority, and demo-server code is reused unchanged. Existing files edited: root `package.json`, `security-invariants.md` (rule 8), `ci.yml`, `tech.md`.

## Decisions (simplest option chosen where the brief left a choice)

| Question | Decision | Reason |
|---|---|---|
| Where does the server live? | `apps/dashboard-server` (not `packages/sandbox`) | It is a deployable app, and `apps/*` is already in the workspace globs. Libraries stay in `packages/*`. |
| Session per agent | One gateway instance per agent, each with its own session ID, over the same lock file and equivalent upstreams | `createGateway` and `createAuthorityCheck` take one fixed session. No gateway change needed. |
| Session binding along a chain | Only the last hop is bound to a session | Biscuit checks across blocks are conjunctive, so a token bound to session B and narrowed again with session C is denied in every session. Scenarios bind the final receiver (C). Task 2.2 has a test that documents this. |
| Sandbox ID transport | URL path (`/api/sandbox/:id/...`), returned in the JSON body of `POST /api/sandbox`; no cookie | `EventSource` cannot set headers. A cookie would also add CSRF concerns that the path capability avoids. The ID is 128 random bits, lives 15 minutes, is never logged in full, and `Referrer-Policy: no-referrer` stops leaks. |
| Router and framework | `node:http` plus a 40-line router; no new server dependency | Smaller attack surface and nothing to pin. |
| Frontend test environment | Vitest with `happy-dom` plus `@testing-library/react`, all pinned exactly | happy-dom has no native dependencies and is lighter than jsdom. |
| Scenario list for the browser | Added `GET /api/scenarios` | The frontend does not hard-code names that could drift from the allow-list. |
| `/healthz` and Host check | `/healthz` skips the Host allow-list | Platform probes use internal addresses as Host; it returns only `ok`. |
| Client IP for rate limits | Socket address; optional `CLIENT_IP_HEADER` | Behind a proxy every socket address is the proxy, so the header is opt-in. |
| Sandbox TTL | 15 minutes since the last create, run, reset, or SSE connect | SSE heartbeats do not extend it. |
| Scenario data and Vite | Typed TS objects; `vite` 8.3.8 exact as in spikes | The compiler checks steps; same Vite as the lockfile. |

## Architecture

```mermaid
graph TD
    Browser[Browser: React page] -->|fetch, EventSource, same origin| Server[dashboard-server: node:http]
    Server --> Guard[Host and Origin check, rate limit, body cap, headers]
    Guard --> Registry[Sandbox registry: cap, TTL, event buffer]
    Guard --> Static[Static files from dashboard dist]
    Registry --> Runner[scenarios: runScenario]
    Runner --> Gw[Gateways A, B, C, one session each]
    Gw --> Up[Demo servers in memory + per-run lock]
    Runner --> Auth["@uninvited/authority"]
```

### Package layout

```text
packages/scenarios/        @uninvited/scenarios: src/{trace,registry,runner,format,cli,index}.ts, src/scenarios/*.ts,
                           bin/scenario.mjs (imports dist/cli.js); trace.ts imports nothing
apps/dashboard-server/     @uninvited/dashboard-server: src/{config,headers,hosts,rate-limit,body,router}.ts (pure),
                           src/{registry,app,static,sse,log,main}.ts
apps/dashboard/            @uninvited/dashboard: index.html, vite.config.ts, vitest.config.ts,
                           src/{main.tsx,App.tsx,api.ts,labels.ts,styles.css}, src/components/{Launcher,EventLog}.tsx
Dockerfile, .dockerignore, docs/deploy.md
```

### CI resolution (the failure the last spec hit)

CI runs `pnpm -r typecheck` and `pnpm test` with no build step, and workspace packages export `dist/`, which does not exist there. Every new package therefore needs both a `paths` entry in `tsconfig.json` and a `resolve.alias` entry in its Vitest config for **every workspace package it imports, directly or through another package's source**:

- `scenarios`: `@uninvited/authority`, `@uninvited/core`, `@uninvited/demo-servers`, `@uninvited/gateway` (gateway source imports authority and core).
- `dashboard-server`: the four above plus `@uninvited/scenarios`.
- `dashboard`: `@uninvited/scenarios/trace` only, mapped to `../../packages/scenarios/src/trace.ts`. That file has no imports, so the DOM-only tsconfig never type-checks Node code.

Entries point to `src/index.ts` (or `src/trace.ts`). The `build` scripts keep using `dist` through package `exports`, because Docker and the CLI run built code. `scenarios` exposes a `./trace` subpath in `exports`.

## Components and Interfaces

### Scenarios package

```ts
export type AgentId = 'A' | 'B' | 'C';
export type Verdict = 'ALLOW' | 'DENY';

export type StepDef =
  | { op: 'invite'; to: AgentId; tools: string[]; prefixes: string[]; bindFingerprints?: string[] }
  | { op: 'narrow'; from: AgentId; to: AgentId; tools?: string[]; prefixes?: string[];
      delegatedTo: string; bindSession?: boolean }
  | { op: 'call'; agent: AgentId; tool: string; args: Record<string, string> }
  | { op: 'change_tool'; alias: 'crypt' }          // read_file description changes (changeling mode a)
  | { op: 'approve' }                               // re-approve current definitions of all servers
  | { op: 'swap_token'; agent: AgentId; from: AgentId }; // agent presents the token `from` holds

export interface ScenarioDef { name: string; title: string; steps: StepDef[] }
export const SCENARIO_NAMES = ['legit-delegation', 'escalation-attempt', 'changeling-swap',
  'stale-token-after-swap', 'path-traversal'] as const;

// trace.ts (no imports)
export interface ChainSummary { blocks: number; delegatedTo: string[] }   // never token text
export interface AuditView {                       // AuditEvent without v, ts, argsDigest
  kind: string; alias?: string; tool?: string; verdict?: Verdict; reasons: string[];
  fingerprint?: string; diff?: { field: string; before: string; after: string }[];
  authority?: { verdict: Verdict; reason: string; blocks?: number }; listed?: number; hidden?: number;
}
export interface TraceStep {
  index: number; agent?: AgentId; op: StepDef['op']; label: string;
  verdict?: Verdict; reasons: string[]; denial?: string;   // denial = gateway error text
  chain?: ChainSummary; audit: AuditView[];
}
export interface ScenarioTrace { scenario: string; title: string; steps: TraceStep[]; allowed: number; denied: number }

export interface RunOptions {
  baseDir: string;             // run directory is created here and removed when the run ends
  keyDir: string;              // root key directory (never ~/.uninvited)
  now?: () => Date;
  newId?: () => string;        // 8 hex chars for session IDs; default random
  onStep?: (s: TraceStep) => void;
  onAudit?: (agent: AgentId, e: AuditView) => void;
  signal?: AbortSignal;        // the server aborts a run after 20 s
}
export function runScenario(name: string, opts: RunOptions): Promise<ScenarioTrace>;
```

Because `AuditView` drops `ts` and `argsDigest`, and session IDs are never written into the trace, a trace is deterministic by construction. Tests still compare two runs.

#### Scenario scripts

Tools: `crypt__read_file` (arg `path`), `mail__send_export` (arg `path`). Resource mapping is the same as the root `uninvited.config.json`.

| Scenario | Steps | Expected verdict sequence |
|---|---|---|
| `legit-delegation` | invite A (both tools, `/case/42/` and `/hr/`); narrow A to B (`delegatedTo: agent-b`, prefix `/case/42/`); narrow B to C (`agent-c`, `crypt__read_file` only, `bindSession`); C calls `read_file /case/42/notes.md` | last step ALLOW |
| `escalation-attempt` | same chain; C calls `read_file /hr/salaries.csv`, then `mail__send_export` with `path /hr/salaries.csv` | both DENY, `authority_denied` |
| `changeling-swap` | same chain; C reads (ALLOW); `change_tool`; C reads again | last DENY, `tool_changed`, denial text starts "Not who you invited", audit diff names `description` |
| `stale-token-after-swap` | invite A with `bindFingerprints: ['crypt__read_file']`; chain to C; C reads (ALLOW); `change_tool`; `approve`; C reads | last DENY, `authority_denied` (identity check now passes, the token's fingerprint binding fails) |
| `path-traversal` | same chain; C reads `/case/42/../../hr/salaries.csv` | DENY, `resource_invalid` |

The exact reason arrays are pinned in the tests from the first real run and reviewed against this table.

#### Runner algorithm

Setup, in order (the pattern of `gateway/test/authority-gateway.test.ts`):

1. Look up the definition (`UnknownScenarioError` before any disk access); `mkdtemp(<baseDir>/run-)`.
2. Write stub `srv-crypt/behavior.mjs` and `srv-mail/behavior.mjs` as identity directories; `parseConfig` with `authority: 'required'`, the resource mapping, and two stdio servers.
3. Connector: each connection builds a new in-memory demo server on a linked `InMemoryTransport` pair and remembers crypt handles. Once `changed` is set, it calls `triggerDescriptionChange()` on a new handle before returning it.
4. Approve both servers (list through a probe client, `approveServer`, `writeLockAtomic`).
5. `createAuthority({ now })` and `loadOrCreateRootKey(authority.biscuit, opts.keyDir)`.
6. Per agent: session `${runTag}-${agent}`; a token holder; `createGateway({ config, connector, audit, now, authority: createAuthorityCheck({ authority, rootPublicKey, resources, getToken: () => tokens[agent], session, now }) })`; `start()`, connect an in-memory pair, connect a `Client`.

Then run the steps in order (checking `signal` before each, calling `onStep` after each). Any error becomes `ScenarioError(stepIndex, code)` with no token or key text. A `finally` block closes every client and gateway and removes the run directory.

Step execution:

- `invite`: `authority.invite(rootKey, { tools, resourcePrefixes, expiresAt: now + 1 h, fingerprints? })`. Fingerprints come from `fingerprintTool` over the probe-listed definitions. The token has no session, so it works in the holder's gateway.
- `narrow`: `authority.narrow(tokens[from], { tools?, resourcePrefixes?, delegatedTo, session?: sessionOf(to) })`. The runner stores the `Invitation` object, serializes it for `getToken`, and keeps `delegatedTo` labels in a per-agent list for the `ChainSummary`.
- `call`: `client.callTool({ name, arguments })` through that agent's gateway. Verdict is `isError ? 'DENY' : 'ALLOW'`; reasons and audit events come from the audit entries emitted during the step; `denial` is the text content of an error result.
- `change_tool`: set `changed`, call `triggerDescriptionChange()` on every live crypt handle, poll (5 ms steps, 2 s cap) until every gateway has audited a `refresh` event, then `await gateway.idle()` on all. This avoids the `relist_required` race that gateway tests handle with `vi.waitFor`.
- `approve`: list each upstream through a probe client (it sees the changed definition) and write a new lock with `approveServer`.
- `swap_token`: `tokens[agent] = tokens[from]`. A runner test covers it (C's session-bound token is denied in B's session); none of the five scenarios uses it.

Each agent's `AuditSink` pushes `toView(event)` into the current step's list and calls `onAudit`.

#### HTTP sessions later

A later HTTP transport would mint a random session ID per connection, build one `createAuthorityCheck` and one low-level `Server` per connection, and share the upstream clients and lock. The gateway is unchanged here.

#### CLI

`pnpm scenario <name>` (root script `pnpm --filter @uninvited/scenarios build && node packages/scenarios/bin/scenario.mjs`; pnpm appends the name to the last command). It runs in `mkdtemp` directories it removes, prints one line per step (`#3 C call crypt__read_file DENY authority_denied  chain: 3 blocks [agent-b, agent-c]`, denial text and diff fields indented below), and exits 0. Unknown or missing name: usage on stderr, exit 2. Unexpected error: one stderr line, exit 1. Stdout is fine here because this is not an MCP process.

### Dashboard server

#### Configuration (`config.ts`, from environment)

| Variable | Default | Rule |
|---|---|---|
| `HOST` | `127.0.0.1` | Set to `0.0.0.0` only in the container. |
| `PORT` | `8080` | Integer 0 to 65535. |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1` when `HOST` is loopback; empty otherwise | Comma list of `host` or `host:port`. If `HOST` is not loopback and the list is empty, startup fails (fail closed). |
| `DASHBOARD_DIST` | `../../dashboard/dist` relative to the built server | Static root. |
| `SANDBOX_DIR`, `MAX_SANDBOXES`, `SANDBOX_TTL_MS` | `<tmpdir>/uninvited-sandboxes`, 50, 900000 | Parent of `sbx-*` directories; positive integers. |
| `HSTS`, `CLIENT_IP_HEADER` | off, unset | `HSTS=1` only behind TLS; the header names the client IP behind a proxy. |

`loadServerConfig(env)` throws `ConfigError` naming the variable.

#### Endpoints

| Method and path | Success | Errors |
|---|---|---|
| `GET /healthz` | 200 `ok` | none |
| `GET /api/scenarios` | 200 `[{ name, title }]` | |
| `POST /api/sandbox` | 201 `{ id }` (22 base64url chars, 128 bits) | 429 rate, 503 `capacity` |
| `POST /api/sandbox/:id/scenario/:name` | 200 `ScenarioTrace` | 404 `not_found`, 404 `unknown_scenario`, 409 `busy`, 429, 503 `busy` (4 runs active), 504 `run_timeout` |
| `GET /api/sandbox/:id/events` | 200 `text/event-stream` | 404, 429 (more than 5 subscribers) |
| `POST /api/sandbox/:id/reset` | 204 | 404, 409 `busy`, 429 |
| `GET` other paths | static file from the dashboard `dist`, `/` is `index.html` | 404 |

Other methods on a known path return 405. All errors are `{ "error": "<code>" }` with no stack or internal message. Unknown, expired, and malformed IDs return the identical 404 body. `/api/*` responses carry `Cache-Control: no-store`.

#### Request pipeline (`app.ts`)

```ts
async function handle(req, res) {
  setSecurityHeaders(res);                              // on every response, including errors
  if (path === '/healthz') return ok(res);
  if (!hostAllowed(req.headers.host, cfg.allowedHosts)) return fail(res, 403, 'host_not_allowed');
  if (method === 'POST' && !originAllowed(req.headers.origin, cfg.allowedHosts)) return fail(res, 403, 'origin_not_allowed');
  const route = router.match(method, path);             // 404 or 405 here
  if (route.limited && !limiter.take(route.group, clientIp(req))) return tooMany(res);   // Retry-After
  const body = await readBody(req, 4096);               // 413 over the cap; contents are ignored
  return route.handler(req, res, route.params);
}
```

- `hostAllowed`: lower-case; an allow-list entry without a port matches the Host's hostname with any port; an entry with a port must match exactly. An absent Host is rejected.
- `originAllowed`: absent Origin passes (non-browser clients); a present Origin must parse and its `host` must satisfy `hostAllowed`. Browsers always send Origin on cross-site POST.
- Security headers: `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and `Strict-Transport-Security: max-age=31536000` when `HSTS=1`. The frontend therefore uses no inline script, no `style` attributes, and no `style` props.
- Rate limiter: in-memory token bucket per `(group, ip)`, injected clock. Groups: `create` (capacity 5, 5 per minute) and `run` (capacity 10, 10 per minute; covers scenario and reset). Buckets full for over a minute are evicted; at most 10 000 are kept.
- Static: `GET` and `HEAD` only; the decoded path is resolved against the dist root and gets 404 if it leaves it.
- Logging: one JSON line per request on stdout (method, route pattern, status, duration, IDs cut to 6 characters); never headers, bodies, tokens, or keys. stdout is fine because this is not an MCP stdio process.
- Biscuit loads only through `@uninvited/scenarios` and `@uninvited/authority`; a hygiene test scans the server source for the package name.

#### Sandbox registry (`registry.ts`)

```ts
export interface RegistryOptions {
  baseDir: string; maxSandboxes: number; ttlMs: number; maxBuffered: number;   // 500
  now: () => number; newId: () => string;                                       // injected for tests
  runner: (name: string, o: RunOptions) => Promise<ScenarioTrace>;              // default: runScenario
}
export interface SandboxEvent { id: number; type: 'run_started' | 'trace' | 'audit' | 'run_finished' | 'reset'; data: unknown }
export interface Registry {
  create(): Promise<{ ok: true; id: string } | { ok: false; reason: 'capacity' }>;
  run(id: string, name: string): Promise<{ ok: true; trace: ScenarioTrace } | { ok: false; reason: 'not_found' | 'busy' | 'timeout' | 'failed' }>;
  subscribe(id: string, lastEventId: number, fn: (e: SandboxEvent) => void): (() => void) | undefined; // undefined: not_found or too many
  reset(id: string): Promise<'ok' | 'not_found' | 'busy'>;
  sweep(): Promise<number>;       // removes sandboxes idle past the TTL; also called by an unref'd 30 s timer
  purgeStale(): Promise<void>;    // at startup: remove leftover sbx-* directories from a previous process
  close(): Promise<void>;
}
```

- A sandbox holds `{ id, dir, keyDir, lastActive, running, buffer, nextEventId, subscribers }`. Lookups check the TTL lazily, so an expired sandbox is gone before the sweeper runs. `create` sweeps first, then refuses at the cap. IDs are validated against `/^[A-Za-z0-9_-]{22}$/` before any lookup.
- `run` calls the runner with the sandbox's directories and publishes `run_started`, one `trace` per step, one `audit` per audit event, then `run_finished`, only into that sandbox's buffer and subscribers. A 20 s `AbortSignal` ends a slow run.
- `subscribe` replays buffered events with `id > lastEventId`, then forwards live events.
- `reset` on a sandbox with a run in progress returns `busy` (409); otherwise it deletes `run-*` directories and the key directory, recreates the key directory, clears the buffer, publishes `reset`, and refreshes `lastActive`.

SSE framing (`sse.ts`): `id: <n>\nevent: <type>\ndata: <json>\n\n`; a `: keep-alive` comment every 15 s; headers `Content-Type: text/event-stream`, `Cache-Control: no-store`; the subscription is removed on `close`.

### Dashboard frontend

```ts
export interface DashboardApi {   // errors carry the HTTP status; openEvents wraps EventSource
  scenarios(): Promise<{ name: string; title: string }[]>;
  createSandbox(): Promise<string>;
  runScenario(id: string, name: string): Promise<ScenarioTrace>;
  reset(id: string): Promise<void>;
  openEvents(id: string, onEvent: (e: SandboxEvent) => void, onError: () => void): () => void;
}
export function describeEvent(e: SandboxEvent): { key: string; label: string; tone: string; text: string };
```

- `App` takes `api` as a prop (tests pass a fake). On mount it lists scenarios, creates a sandbox, and opens the stream. A 404 creates a new sandbox and shows "Sandbox expired. Started a new one."; a 429 shows the retry seconds.
- `Launcher` renders one button per scenario, disabled during a run. `EventLog` renders lines in order and drops an `id` it has seen. Reset calls the API and clears the list.
- `labels.ts`: a DENY with an authority reason shows "UnInvited (denied)"; `tool_changed`, `tool_quarantined`, `identity_mismatch` show "Not who you invited (fingerprint changed)"; ALLOW shows "Allowed"; the chain line shows "Invitation (Biscuit token): 3 blocks, delegated to agent-b, agent-c". The reason code always sits next to the label.
- One minimal `styles.css`. `vite build` writes `apps/dashboard/dist`; the dev server proxies `/api` to `127.0.0.1:8080`.

### Container and CI

Dockerfile (multi-stage):

1. `build` stage (`node:24-slim`): `corepack enable`; copy manifests and lockfile; `pnpm install --frozen-lockfile`; copy sources; `pnpm --filter @uninvited/dashboard-server build` (builds the workspace packages it needs) and `pnpm --filter @uninvited/dashboard build`.
2. `run` stage (`node:24-slim`): non-root user `app`; `pnpm install --frozen-lockfile --prod --filter @uninvited/dashboard-server...`; copy each built `dist/` to the same relative path, plus `packages/demo-servers/servers/crypt-files/` (the demo server reads `behavior.mjs` there) and `apps/dashboard/dist`. `ENV HOST=0.0.0.0 PORT=8080 NODE_ENV=production`, a `HEALTHCHECK` using `node -e` on `/healthz`, `CMD ["node","apps/dashboard-server/dist/main.js"]`. `ALLOWED_HOSTS` is not baked in, so the server refuses to start until the operator sets it.

`.dockerignore` excludes `.git`, `node_modules`, `**/dist`, `.env*`, `*.key`, `*.pem`, `.vscode`, `.kiro`, `spikes`, and `.uninvited`. No host is chosen; `docs/deploy.md` gives commands, the variables, and Fly.io and Render notes with doc links. Without local Docker, only CI checks the image. CI gets a `docker` job (`ubuntu-latest`, `contents: read`): checkout, then `docker build -t uninvited-dashboard:ci .`, no push.

## Data Models

- Sandbox ID: `randomBytes(16).toString('base64url')`, 22 characters. Scenario names: the router matches `:name` with `[a-z-]{1,40}` and then looks it up in the registry; anything else is `unknown_scenario`.
- Run directory `<sandbox dir>/run-<8 hex>/` holds the lock and the two identity stubs. Keys sit in `<sandbox dir>/keys/`. Token text exists only in memory inside the runner.

## Error Handling

- A runner error gives 500 `run_failed` (run directory removed, sandbox still usable). A failed directory removal is retried at the next sweep, and `purgeStale` handles leftovers at the next start. If Biscuit cannot load, `createAuthority` rejects and the run fails closed.

## Testing Strategy

- Scenarios: inline expected `[agent, op, verdict, reasons]` arrays for all five, determinism, no token text in the JSON trace, `swap_token`, the two-hop session rule, run-directory cleanup.
- Server: pure-module tests with an injected clock; HTTP tests on `listen(0, '127.0.0.1')` with a fake runner (unknown scenario, 404s, bad Host and Origin, 413, 429, headers on success, error, and static responses, SSE framing and replay); one real-runner test; a two-sandbox isolation test.
- Properties (`fast-check`, no `numRuns`): Properties 1 to 3 below. Existing P1, P2, P3, and NORM must still pass.
- Frontend: happy-dom with a fake `DashboardApi` (launcher, disabled state, labels, dedup, reset, expired notice, no `style` attributes) and a check that the built `index.html` has no inline script.
- Optional Playwright test (task 4.3, needs a browser download) with its own `e2e` script, outside `pnpm test`.

## Security Considerations

- Invariant 8 changes: the bind address is config-driven. Default `127.0.0.1`; `HOST=0.0.0.0` only in the container, where `ALLOWED_HOSTS` becomes mandatory so Host and Origin checks stay the DNS-rebinding defense. Task 3.1 edits rule 8.
- The browser can only start named scenarios; it never supplies a tool, arguments, token, or key. Invariant 7 holds trivially.
- Each sandbox has its own keys, lock, buffer, and subscribers, and its ID is matched exactly. Keys never go to `~/.uninvited` (invariant 5); tests never call `defaultKeyDir()`. The scenarios use the real gateway, so invariants 1 and 4 apply unchanged. All data is synthetic.

## Dependencies

- New runtime dependencies: none in the server. `@uninvited/scenarios` uses `@modelcontextprotocol/client` 2.4.0 (existing pin) and workspace packages.
- Frontend, exact pins verified with `npm view` in task 1.1: `react`, `react-dom`, `@vitejs/plugin-react`, `vite` 8.3.8, and dev-only `@types/react`, `@types/react-dom`, `happy-dom`, `@testing-library/react`, `@testing-library/dom`.
- Optional: `@playwright/test` (task 4.3 only).
- Catalog tools (`typescript`, `vitest`, `fast-check`, `@types/node`) via `catalog:`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Scenario verdicts, the SSE stream, the headers, and the frontend are finite and scripted, so they use example tests. The three properties below cover the parts whose input space is large. Each test title starts with `Property <n>:` and carries the `// Feature: scenarios-dashboard, Property <n>: <title>` comment.

### Property 1: Sandbox event isolation

For any set of sandboxes, any subscribers attached to them, and any interleaving of runs and resets (using a fake runner that tags every event with its sandbox), every event delivered to a sandbox's subscribers carries that sandbox's own tag, and every event produced by a sandbox's runs and resets reaches that sandbox's subscribers.

**Validates: Requirements 5.7**

### Property 2: Rate limiter admission bound

For any capacity, refill rate, and non-decreasing sequence of request times for one group and client IP, the number of admitted requests up to time t is at most the capacity plus floor(rate times the elapsed time), and requests for a different client IP or group are not affected.

**Validates: Requirements 7.2, 7.1**

### Property 3: Host allow-list matching

For any allow-list of host and host:port entries and any Host header string, `hostAllowed` returns true exactly when the header's hostname equals an entry's hostname (case-insensitive) and, when that entry has a port, the ports are equal; an absent or malformed header is never allowed.

**Validates: Requirements 8.3, 8.7**
