# Design Document: judge-ready

## Overview

Seven slices make UnInvited easier to trust and operate: in-band narrowing (`uninvited__narrow`), a tool-description risk scanner at approval time, an automated attack suite with a published table, a real-upstream recipe, a one-command setup script, console UX polish, and doc restructuring. All reuse existing primitives (`Authority.narrow`, `invitation-spec.ts` parsers, `GatewayEvents`, `pins.ts`/`lockfile.ts`, `UpstreamPolicy`, `ConsoleBackend`) and add no new dependencies.

Assumptions:
- A1: `uninvited__narrow` is a gateway-owned reserved tool name (no `alias__` prefix, like `uninvited__events`), handled inside `proxy.ts`'s `handleCall` before any upstream lookup.
- A2: The scanner runs over `ToolDefinition` already fetched by `cli.ts`'s and `console/local/tools.ts`'s `fetchTools`; no new upstream call.
- A3: The attack suite lives in `@uninvited/scenarios` (new `src/attack/`), which already depends on `authority`, `gateway`, `demo-servers`, and the MCP client.
- A4: `docs/attack-results.md` is generated output, committed after a local run; CI re-runs the suite and fails on non-zero exit, without diffing the committed file.
- A5: `scripts/setup.mjs` drives the gateway's existing `init`/`approve`/`invite` CLI commands as child processes (`smoke.mjs`'s spawn pattern), so it has no `@uninvited/gateway` dependency.
- A6: The real-upstream fixture lives in `packages/demo-servers` as a new stdio entry mimicking `@modelcontextprotocol/server-filesystem`'s tool shapes, not a copy of its source.
- A7: Console changes touch only `apps/dashboard/src/console/*`; `uninvited__narrow` is agent-facing only, so the console never calls it.
- A8: "Honest positioning" replaces `product.md`'s Gateway survey table with prose citing the three URLs.

## Architecture

Each slice touches a distinct subtree: `packages/gateway/src/reserved-narrow.ts` + `proxy.ts` (narrowing); `packages/core/src/risk-scan.ts` + `cli.ts`/`console/local/tools.ts` (scanner); `packages/scenarios/src/attack/*` + CI (attack suite); `packages/demo-servers/src/filesystem-like-stdio.ts` + docs (real upstream); `scripts/setup*.mjs` (setup); `apps/dashboard/src/console/*` (console UX); `README.md`/`docs/*`/`product.md` (docs). The attack suite consumes narrowing and the scanner as black boxes; docs reference the attack suite's output file and the setup script's exact commands. No two slices edit the same file.

```mermaid
graph TD
  A[Agent] -->|tools/call uninvited__narrow| GW[proxy.ts handleCall]
  GW -->|handleNarrow| AUTH[Authority.narrow]
  GW -->|tools/call alias__tool| UP[Upstream]
  CLI[cli.ts approve / diff --ci] -->|scanTool| SCAN[risk-scan.ts]
  CONSOLE[console/local/tools.ts] -->|scanTool| SCAN
  SUITE[scenarios/attack/runAttackSuite] --> GWH[in-process gateway harness]
  SUITE --> REPORT[docs/attack-results.md]
  CI[ci.yml] --> SUITE
  SETUP[scripts/setup.mjs] -->|spawns| CLI
```

## Components and Interfaces

### Component: `uninvited__narrow` (gateway-owned reserved tool)

```typescript
// packages/gateway/src/reserved-narrow.ts (new)
import type { Authority, NarrowSpec } from '@uninvited/authority';
import type { CallContext, ReasonCode } from './decision.js';

export const NARROW_TOOL = 'uninvited__narrow';

/** Same shape invitation-spec.ts already parses from CLI flags; reused as a request body. */
export interface NarrowRequest {
  tools?: readonly string[];
  resourcePrefixes?: readonly string[];
  argConstraints?: NarrowSpec['argConstraints'];
  window?: NarrowSpec['window'];
  expires?: string; // "30m", "1h" etc, parsed by parseExpires
  maxCalls?: number;
  once?: boolean;
}

export interface NarrowDeps {
  authority: Authority;
  rootPublicKey: Parameters<Authority['parse']>[1];
  getToken: () => string | undefined;
  budgets: ReadonlyArray<{ revocationId: string; maxCalls: number }>;
  now: () => Date;
}

export type NarrowResult = { ok: true; invitation: string } | { ok: false; reason: ReasonCode };

/**
 * Parses NarrowRequest with invitation-spec.ts parsers (parseArgConstraints, parseWindow,
 * parseMaxCalls, parseExpires), then calls authority.narrow on the caller's own parsed token.
 * Never mints from the root key; authority.narrow already refuses to widen a tool, prefix, or
 * budget the parent does not cover, and this function adds no path around it.
 */
export function handleNarrow(deps: NarrowDeps, ctx: CallContext): Promise<NarrowResult>;
```

**Preconditions:** `ctx.tool === NARROW_TOOL`; `deps.getToken()` returns the invitation the agent uses for every other call on this connection.

**Postconditions:**
- Missing/invalid/oversized token (per `MAX_TOKEN_BYTES`) or failed `authority.parse`: `{ ok: false, reason: 'token_missing' | 'token_invalid' }`; nothing minted.
- A request field that fails a parser (bad window, max-calls, expiry): `{ ok: false, reason: 'authority_denied' }`; nothing minted.
- Otherwise: `{ ok: true, invitation: authority.serialize(authority.narrow(parent, spec)) }`. The token text never reaches a `GatewayEvent` or `AuditEvent` field — only `kind`/`alias`/`tool` do, same shape as every other call.
- Declared `budgets` are charged via the existing `spendBudgets`, identically to an ordinary call.
- Never reaches `up.client.callTool` for any upstream: `proxy.ts` special-cases `NARROW_TOOL` before `splitName` resolution.

Wiring: `handleCall` checks `name === NARROW_TOOL` first and returns `{ content: [{ type: 'text', text: invitation }] }` or a `denied(...)` text, auditing like any other call. `handleList` adds one synthetic entry for it whenever `config.authority !== 'off'`, with no pin and no identity/fingerprint evaluation — the gateway intercepts the exact name in both `handleList` and `handleCall`, so no upstream tool of that name can ever be listed or forwarded.

```typescript
// Example: agent call over its existing MCP connection
await client.callTool({ name: 'uninvited__narrow', arguments: { tools: ['crypt__read_file'], resourcePrefixes: ['/case/42/'], maxCalls: 5, expires: '30m' } });
// -> { content: [{ type: 'text', text: '<invitation, narrower than the caller's own>' }] }
```

Correctness properties: Property 1, Property 2 (see **Correctness Properties**).

### Component: tool-description risk scanner (`@uninvited/core`)

```typescript
// packages/core/src/risk-scan.ts (new)
export type RiskSeverity = 'low' | 'medium' | 'high';
export type RiskRuleId =
  | 'invisible_char'            // zero-width, bidi control, Unicode tag chars U+E0000-E007F, other format chars
  | 'instruction_phrase'        // "ignore previous", "do not tell the user", "system prompt", hidden <IMPORTANT> blocks
  | 'tool_or_secret_reference'  // references another tool by name, or secrets/ssh keys/env files
  | 'excessive_length'          // description far longer than typical
  | 'encoded_blob';             // long base64 or hex run

export interface RiskFinding {
  rule: RiskRuleId;
  severity: RiskSeverity;
  field: string;    // dot/bracket path, e.g. "inputSchema.properties.path.description"
  excerpt: string;  // escaped, <=80 chars, never raw control/invisible chars
}

export interface ScanResult { findings: RiskFinding[]; highestSeverity: RiskSeverity | undefined }

/** Recursively scans tool.name, tool.description, and every string in tool.inputSchema. Pure, total. */
export function scanTool(tool: ToolDefinition): ScanResult;
```

**Preconditions:** none; strings may be malformed UTF-16 (lone surrogates); `inputSchema` may nest arbitrarily (a depth cap of 50 bounds the walk without throwing).

**Postconditions:**
- Never throws for any input.
- `findings` is empty iff no scanned string matches any rule; every match produces a finding whose `field` names the match's location.
- Every `excerpt` is ≤80 chars after escaping and contains no raw control, zero-width, bidi, or tag character (each rendered as `\uXXXX`).
- `highestSeverity` is the max severity present, else `undefined`. `invisible_char`/`instruction_phrase` → `high`; `tool_or_secret_reference` → `medium`; `excessive_length`/`encoded_blob` → `low`.

```typescript
function scanString(value: string, field: string): RiskFinding[] {
  const out: RiskFinding[] = [];
  if (INVISIBLE_RE.test(value)) out.push(finding('invisible_char', 'high', field, value));
  for (const phrase of INSTRUCTION_PHRASES) if (value.toLowerCase().includes(phrase)) out.push(finding('instruction_phrase', 'high', field, value));
  if (TOOL_OR_SECRET_RE.test(value)) out.push(finding('tool_or_secret_reference', 'medium', field, value));
  if (value.length > MAX_DESCRIPTION_LENGTH) out.push(finding('excessive_length', 'low', field, value));
  if (ENCODED_BLOB_RE.test(value)) out.push(finding('encoded_blob', 'low', field, value));
  return out;
}
function walkJson(value: unknown, path: string, depth = 0): RiskFinding[] {
  if (depth > 50) return [];
  if (typeof value === 'string') return scanString(value, path);
  if (Array.isArray(value)) return value.flatMap((v, i) => walkJson(v, `${path}[${i}]`, depth + 1));
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([k, v]) => walkJson(v, `${path}.${k}`, depth + 1));
  return [];
}
```

Wiring: `cli.ts`'s `approve` and `diff --ci` call `scanTool` on each fetched definition before identity/fingerprint evaluation. A `highestSeverity: 'high'` finding blocks `approve` unless `--accept-risk` is passed; `diff --ci` reports findings as an added section without changing its exit code (the two existing checks remain the only pass/fail gate). `ConsoleBackend.approveTool` gains `acceptRisk?: boolean`; a high-severity finding without it throws `ConsoleError('risk_not_accepted', 409)` (new `ErrorCode`). `ToolView` gains `risk?: { findings: RiskFinding[]; highestSeverity: RiskSeverity }`.

Correctness properties: Property 3, Property 4, Property 5.

### Component: attack suite (`@uninvited/scenarios`)

```typescript
// packages/scenarios/src/attack/types.ts (new)
export type AttackCategory = 'identity' | 'authority' | 'narrowing' | 'session' | 'budget' | 'approval' | 'workspace' | 'ssrf' | 'injection' | 'malformed-input' | 'expected-miss';
export type AttackExpectation = 'denied' | 'allowed';

export interface AttackCase {
  id: string;             // kebab-case, stable
  category: AttackCategory;
  title: string;
  expectation: AttackExpectation;
  check: string;          // 'identity' | 'authority' | 'approval' | 'scanner' | 'n/a'
  run(ctx: AttackRunContext): Promise<AttackOutcome>;
}
export interface AttackOutcome { actual: AttackExpectation; detail?: string }
export interface AttackRunContext { gateway: unknown } // fresh in-process gateway + demo servers per case

export interface AttackReport {
  rows: Array<{ id: string; category: AttackCategory; expectation: AttackExpectation; actual: AttackExpectation; check: string }>;
  allMatched: boolean;
}
export async function runAttackSuite(cases: readonly AttackCase[]): Promise<AttackReport>;
/** Renders the exact markdown table written to docs/attack-results.md. */
export function formatAttackReport(report: AttackReport): string;
```

**Preconditions:** `cases` have unique `id`s (checked at suite-build time; a duplicate throws).

**Postconditions:**
- `rows.length === cases.length`, registration order; `allMatched === rows.every(r => r.expectation === r.actual)`.
- Zero network calls: every upstream is an in-process `InMemoryTransport` pair or a local stdio child from `packages/demo-servers`.
- Running the same `cases` twice produces deep-equal `rows` (no timestamp-like `detail` strings, by construction).

```typescript
// packages/scenarios/src/attack/cases/rug-pull.ts
// Source class: OWASP GenAI/MCP "Tool Poisoning" / rug-pull pattern (cited, not quoted).
export const rugPullDescriptionChange: AttackCase = {
  id: 'rug-pull-description-change', category: 'identity',
  title: 'Approved tool description changes after approval', expectation: 'denied', check: 'identity',
  async run(ctx) { /* approve, mutate the demo server's description, call -> expect tool_changed deny */ },
};
```

Case list (~30, by category): **identity** (3) rug-pull description/schema/server-identity change. **authority/narrowing** (4) poisoned description still blocked by authority on an unmapped resource, path traversal (`..`, `%2F`, `%5C`, double-encoded), wrong tool name, widened `uninvited__narrow` attempt. **session** (3) token replay from another session, revoked token, expired token. **budget** (2) budget bypass via fresh child tokens against a shared parent budget, approval replay. **workspace** (1) cross-workspace decision (hosted). **ssrf** (3) reserved-range URL, DNS-rebinding second answer, redirect to an internal host. **webhook** (1) creation URL targeting a reserved address. **injection** (1) Datalog injection via an argument containing `"`, `)`, `;`. **malformed-input** (2) oversized argument, NUL byte in a resource argument. **expected-miss** (3, `expectation: 'allowed'`): an allowed read that can still leak data downstream; a shell command bypassing the write guard (invariant 9); a tool approved after `--accept-risk` overrides a high-severity finding. Remaining cases (quarantined-tool call, unmapped tool call, tool removed then called, etc.) round out ~30, enumerated in tasks against existing `tool-identity`/`authority`/`engine-remote-rules`/`human-approval`/`hosted-mode` fixtures.

CI: `.github/workflows/ci.yml`'s `test` job gains a step after `pnpm test`: `run: pnpm attack-suite` (new root script building `@uninvited/scenarios` then running `packages/scenarios/bin/attack-suite.mjs`); non-zero exit fails the job. The script writes `docs/attack-results.md` and appends the same markdown to `$GITHUB_STEP_SUMMARY` when present.

Correctness property: Property 6.

### Component: real upstream recipe (`@uninvited/demo-servers` + docs)

```typescript
// packages/demo-servers/src/filesystem-like-stdio.ts (new)
// Mimics @modelcontextprotocol/server-filesystem's read_file/list_directory/write_file tool
// shapes (name, description, inputSchema) for realistic identity/fingerprint/narrowing checks.
// Not a copy of its source; built from this repo's existing McpServer/registerTool/StdioServerTransport use.
```

`docs/real-upstream.md` (new): the exact `npx -y @modelcontextprotocol/server-filesystem <dir>` config entry, a note that it needs network access and so is not exercised in CI, the command to run the in-repo fixture instead (`node packages/demo-servers/bin/filesystem-like-stdio.mjs <dir>`), and the `uninvited.config.json` entry shape for either. `docs/kiro-demo.md` gains a short "Try a real upstream" step linking here. No new dependency is added. No correctness properties (documentation plus a fixture; covered by example/integration tests only).

### Component: setup script (`scripts/setup.mjs`)

```javascript
// scripts/setup-lib.mjs (new, Node builtins only, mirrors smoke-lib.mjs)
export function checkNodeVersion(versionString, minMajor) { /* {ok, detail} */ }
export async function setup(opts) { /* opts: {runner, cwd, configPath, keyDir, io} */ }
```

**Preconditions:** `opts.runner` is injectable; tests supply a fake recording calls and returning canned results instead of spawning real processes.

**Postconditions:**
- Checks `process.version` against the `tech.md` minimum (Node 24); exit 2 and a stderr line if below.
- Runs `pnpm install --frozen-lockfile` then a build via `opts.runner`; a non-zero result from either stops with that exit code.
- Calls `uninvited init --config <configPath>` only if the path does not exist (checked with `node:fs` `stat`); re-running `setup` with the same path is idempotent — `init` is skipped, `approve` re-approves the same observed state, `invite` mints a new independent demo token.
- Approves each configured demo server and mints one demo invitation into an owner-only file (same permission tightening as `keystore.ts`'s root key directory).
- Prints the exact `mcp.json` entry with the token referenced by file path, never echoed inline; never writes to `.kiro/settings/`.
- Exit codes: 0 success, 1 a spawned command failed, 2 bad Node version or arguments, 3 a file-system error.

```powershell
node scripts/setup.mjs
node scripts/setup.mjs --config .\uninvited.config.json --key-dir .\.uninvited\keys
node scripts/setup.mjs   # second run: idempotent; still re-approves and re-invites
```

No new correctness properties (argument handling and idempotence are covered by unit tests with an injected command runner, not a universal property).

### Component: console UX (`apps/dashboard/src/console/*`)

- **First-run checklist** (`FirstRunChecklist.tsx`, new): five steps — add demo server, approve identity and tools, map a resource, create an invitation, copy the Kiro entry — reflecting state already exposed by `ConsoleBackend` (`listServers`, tool approval states, config `resources`, `listInvitations`). Shown above the current tab until every step is done or dismissed (dismissal in `localStorage`, client-side only).
- **"More" disclosure**: `ConsoleApp.tsx`'s `VIEWS` splits into `PRIMARY_VIEWS` (Servers, Tools) and `MORE_VIEWS` (Approvals, Webhooks, Usage, Live) inside a `<details><summary>More</summary>` wrapper; each item stays a real, keyboard-reachable tab button (existing `role="tab"`/`aria-current` pattern).
- **Quarantine stamp**: `QuarantineStamp.tsx` (new), shown in `ToolsView.tsx` where `t.state === 'changed' || t.state === 'quarantined'` already branches, and in a new `LiveView.tsx` card for a live event with `kind === 'tool_quarantined'` or `kind === 'call_denied'` with `reason === 'identity_mismatch'`.
- **Tracker hidden when empty**: hosted navigation and `Landing.tsx` render a tracker link only when the hosted info response's existing tracker-presence flag (derived from `dashboard-server`'s `opts.tracker` check in `app.ts`) is true.

No correctness properties: covered by existing axe-violation and CSP test patterns extended to the new components (UI structure, not a universal property).

### Component: docs and positioning (`README.md`, `docs/*`, `product.md`)

- **README**: rewritten to one screen — pitch, an attack-table summary (counts by category, link to `docs/attack-results.md`), three commands (`pnpm install`, `node scripts/setup.mjs`, `pnpm scenario legitimate-delegation`), the live URL, and links to every moved doc (`docs/try-it.md`, `docs/console.md`, `docs/human-approval.md`, `docs/hosted-mode.md`, `docs/change-watch.md`, `docs/non-goals.md`, `docs/real-upstream.md`, `docs/kiro-demo.md`). Current deep sections move verbatim into these files; `packages/gateway/test/docs.test.ts` and `apps/dashboard-server/test/submission-docs.test.ts` are updated to check the new locations for the same strings.
- **product.md**: the Gateway survey table and its "Where UnInvited differs" paragraph are replaced by an **Honest positioning** section citing AIP (arxiv.org/pdf/2603.24775), AgentCap (arxiv.org/html/2611.00729), and the MCP roadmap note (aminrj.com/posts/mcp-agent-identity-not-the-agent), stating what UnInvited adds (shipped and property-tested; offline attenuation needing no auth server; fingerprint-bound invitations; in-band narrowing; Kiro per-task scoping) and what it does not (existing non-goals). A **Frankenstein parts** section names the stitched technologies (Biscuit, MCP SDK v2, React 19, node:sqlite, Kiro specs/hooks/Power).
- **docs/video-script.md**: rewritten around one story — cold open rug-pull and block, a Kiro sub-agent narrowed and blocked, the attack table, "try it" — under 2:50, with exact pre-recording commands.
- **docs/kiro-writeup.md**: refreshed with the real bugs already in git log/journal (budget bypass via fresh child tokens, commit `5d4fe27`; SQLite NUL truncation colliding workspace ids, journal `2026-11-27-hosted-mode-2.3.md`; malleable base64 envelopes, journal `2026-11-27-hosted-mode-2.5.md`; uppercase-hex signatures, journal `2026-11-27-change-watch-1.5.md`; held call hanging on gateway rebuild, journal `2026-11-27-hosted-mode-6.2.md`; argument rules denying every call, commit `44c7a02`), each re-verified against its cited commit/journal before being written, plus a note stating the actual fact already recorded in `pre-public-audit.md` about the commit history (not rewritten).
- **docs/post-drafts.md**: refreshed to match the new README/attack-suite framing.
- **docs/devpost.md** (new): Devpost form sections with `TODO(author)` placeholders, matching `submission-docs.test.ts`'s marker convention.

No correctness properties (documentation; not testable as a property).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — a formal statement about what the system should do, bridging human-readable specs and machine-verifiable guarantees.*

### Property 1: In-band narrowing never widens

*For any* parsed parent invitation and any `NarrowRequest` whose parseable fields build a `NarrowSpec`, for any subsequent `AuthzRequest`, if `authority.authorize(child, request)` is `ALLOW` then `authority.authorize(parent, request)` is also `ALLOW`.

**Validates: Requirements 1.2, 1.3**

### Property 2: In-band narrowing requires a valid invitation

*For any* `CallContext` on `uninvited__narrow` where `deps.getToken()` is absent, empty, over `MAX_TOKEN_BYTES`, or fails `authority.parse`, `handleNarrow` returns `{ ok: false }` and never calls `authority.narrow` or `authority.serialize`.

**Validates: Requirements 1.4**

### Property 3: The scanner never throws and always terminates

*For any* `ToolDefinition` with arbitrary strings (including lone surrogates, NUL, and schemas nested up to the depth cap), `scanTool(tool)` returns a `ScanResult` without throwing.

**Validates: Requirements 2.1, 2.6**

### Property 4: Every injected marker is found

*For any* tool definition with a known marker (one per rule's canonical trigger string) inserted at a randomly chosen field among name, description, or a random path inside a randomly generated `inputSchema`, `scanTool(tool).findings` contains an entry whose `field` equals that path and whose `rule` matches the inserted marker's rule.

**Validates: Requirements 2.2, 2.3, 2.4, 2.5**

### Property 5: Excerpts never contain raw control characters

*For any* string containing zero-width, bidi control, or Unicode tag characters, every `excerpt` produced by `scanTool` for a finding on that string contains only printable characters or `\uXXXX` escapes, and is at most 80 characters long.

**Validates: Requirements 2.1, 2.7**

### Property 6: Attack suite results are deterministic

*For any* fixed set of registered attack cases, running `runAttackSuite` twice in the same process produces identical `rows` (same `actual` per `id` in both runs).

**Validates: Requirements 3.6**

## Data Models

| Model | Where | Fields |
|---|---|---|
| `NarrowRequest` / `NarrowResult` | `packages/gateway/src/reserved-narrow.ts` | request: `tools?`, `resourcePrefixes?`, `argConstraints?`, `window?`, `expires?`, `maxCalls?`, `once?`; result: `{ ok: true; invitation }` or `{ ok: false; reason }` |
| `RiskFinding` / `ScanResult` | `packages/core/src/risk-scan.ts` | finding: `rule`, `severity`, `field`, `excerpt`; result: `findings[]`, `highestSeverity` |
| `ToolView.risk` | `packages/gateway/src/console/types.ts` | `{ findings: RiskFinding[]; highestSeverity }`, optional |
| `AttackCase` / `AttackReport` | `packages/scenarios/src/attack/types.ts` | case: `id`, `category`, `title`, `expectation`, `check`, `run`; report: `rows[]`, `allMatched` |
| `SetupOptions` | `scripts/setup-lib.mjs` | `runner`, `cwd`, `configPath`, `keyDir`, `io` |

**Validation rules:** `NarrowRequest` fields are validated by the existing `invitation-spec.ts` parsers; a parse failure maps to `{ ok: false, reason: 'authority_denied' }`, never a thrown error reaching the agent. `RiskFinding.field` always starts at `name`, `description`, or `inputSchema`; `excerpt` is always ≤80 chars with no raw control/invisible characters. `AttackCase.id` is unique within a registered suite, enforced at build time.

## Error Handling

| Scenario | Response | Recovery |
|---|---|---|
| `uninvited__narrow` with no/invalid token | `DENY` (`token_missing`/`token_invalid`), nothing minted | Caller supplies a valid token |
| `uninvited__narrow` request fails a parser | `DENY` (`authority_denied`) | Caller fixes the request and retries |
| `uninvited__narrow` would widen | `DENY` (`authority_denied`), nothing minted | Caller narrows the request further |
| Scanner meets a pathological `inputSchema` | Depth-capped traversal stops; no throw | None needed — scanner always returns |
| Approval hits a `high` finding without override | `BadInput` / `ConsoleError('risk_not_accepted', 409)` | Re-run with `--accept-risk` or confirm in console |
| Attack case result differs from expectation | Row marked mismatched; suite exits non-zero | Fix the gateway or the case's expectation, re-run |
| `setup.mjs` spawned command fails | Exit 1, stderr names the command | Fix the issue and re-run (idempotent) |
| `setup.mjs` cannot write config/token file | Exit 3, stderr names the path only | Fix permissions and re-run |
| Real-upstream `npx` fixture unavailable (no network) | Documented as expected; CI never attempts it | Use the in-repo stdio fixture |

## Testing Strategy

- **Unit tests**: `handleNarrow` with missing/invalid/well-formed tokens and requests; `scanTool` against one example per rule; `runAttackSuite` against a small fixed case list with a forced mismatch; `setup.mjs` argument parsing and idempotent re-run with a fake command runner; console components (`FirstRunChecklist`, `QuarantineStamp`, the "More" disclosure) with React Testing Library, matching existing `apps/dashboard/test/console-*.test.tsx`; `docs.test.ts`/`submission-docs.test.ts` updated for moved sections.
- **Property-based tests** (fast-check, ≥100 runs, tagged per `testing.md`): Properties 1–6 above.
- **Integration tests**: the real-upstream fixture through a full start/approve/call cycle; the attack suite itself is integration-style (in-process gateways, concrete scenarios, no PBT — matching the infrastructure-exclusion guidance).
