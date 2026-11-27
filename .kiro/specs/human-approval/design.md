# Design Document: human-approval

## Overview

A workspace (local console or hosted) lists Approval_Rules naming a tool (`alias/tool` or `alias/*`) and an optional resource prefix. When the identity check and the authority check both allow a matching call, the gateway holds it: it creates a Pending_Request, emits an event, and waits. Allow once releases that call. Deny, the hold limit, gateway close, a lost connection, or a full queue returns a deny with its own reason code. Approval is a third gate that only subtracts: it never runs for a call the first two checks denied, and a released call is checked again before it is forwarded. TypeScript 7, ESM, no new dependencies.

## Assumptions

- A1: Tool-call wait limits of Kiro and other MCP clients are unverified. The design works if a client waits only briefly (see "Client waits").
- A2: Local mode runs one gateway per config. The `serve` and `ui` processes share an owner-only approvals directory, as they share the usage and revocation directories.
- A3: The approver is authenticated by the existing console session (local) or workspace key (hosted).
- A4: The SDK request handler exposes an abort signal. Unverified; task 4.2 checks the typings and otherwise uses the server `onclose` hook.
- A5: Hosted pending requests are in memory only; restart, eviction, or rebuild denies every hold.
- A6: Rules are read on each matching decision; an unreadable source denies.
- A7: The queue bound is per gateway instance.

## Architecture

```mermaid
graph TD
    Agent[MCP client] -->|tools/call| Proxy[handleCall]
    Proxy --> Decide[decideCall: identity, authority]
    Decide -->|both allow| Gate[ApprovalGate]
    Gate -->|no rule| Fwd[forward]
    Gate -->|rule| Store[(ApprovalStore)]
    Gate --> Bus[events + audit]
    Console[/api/approvals/] --> Port[ApprovalsPort] --> Store
    Gate -->|Allow| Recheck[decideCall again] --> Fwd
```

Local: `FileApprovalStore` in `approvalDir` (default `.uninvited/approvals`). Hosted: one `MemoryApprovalStore` per workspace, owned by `WorkspaceGateways`.

## Decision: client waits

Choice: a short bounded hold plus a single-use Approval_Grant.

- The gate holds up to `holdMs` (default 15000, bounds 1000 to 120000).
- With no decision, the call is denied (`approval_timeout`) and the request stays `lapsed` for `graceMs` (default 60000, bounds 5000 to 300000). The deny text names the request id and says to allow it and retry.
- An Allow on a held or lapsed request creates one grant bound to the Request_Key: alias, tool, fingerprint, resource, and an HMAC digest of the canonical arguments (random key per gate, never stored). The next call with that key consumes the grant. Any other call creates a new request.

Why: a hold alone fails when the client gives up before the person answers (A1); a grant alone adds a retry to every approval. Combined, the common case needs no retry and the slow case needs one. The grant is exact-argument, bounded by `graceMs`, consumed by compare-and-set, and lost on restart. An identical retry reuses the lapsed request, so retries do not fill the queue.

## Route table (agreed by server and UI tasks)

Mounted in `createRoutes`, so the hosted table inherits it. Every route needs the console session bearer (local) or workspace key (hosted).

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | `/api/approvals` | none | 200 `ApprovalListView` | 401 |
| POST | `/api/approvals/:id/decision` | `{ "decision": "allow" \| "deny" }` | 200 `ApprovalDecisionView` | 400 `invalid_input`, 404 `not_found`, 409 `conflict` |
| GET | `/api/approvals/rules` | none | 200 `ApprovalSettings` | 401 |
| PUT | `/api/approvals/rules` | `ApprovalSettings` | 200 `ApprovalSettings` | 400 `invalid_input` |

`not_found` covers an unknown id, another workspace's id, and an expired request. `conflict` means a decision already exists. `APPROVAL_ROUTES` in `console/types.ts` lists the pairs for both sides' tests.

## Components and Interfaces

```ts
export interface ApprovalRule { tool: string; resourcePrefix?: string; preview?: boolean }
export interface ApprovalSettings { rules: ApprovalRule[]; holdMs: number; graceMs: number; maxPending: number }
export type ApprovalReason = 'approval_denied' | 'approval_timeout' | 'approval_queue_full'
  | 'approval_unavailable' | 'approval_aborted' | 'approval_stale';

export interface PendingRecord {
  id: string; scope: string; ownerPid?: number;      // id: 128-bit random hex
  alias: string; tool: string; resource?: string;    // normalized, cut to 256
  argNames: string[]; preview?: Record<string, string>; // names only; preview only if the rule opts in
  fingerprint: string; argsDigest: string;
  state: 'held' | 'lapsed'; holdUntilMs: number; graceUntilMs: number;
}
export interface ApprovalStore {
  readonly scope: string;
  create(r: PendingRecord, max: number): Promise<'ok' | 'full'>;
  list(nowMs: number): Promise<PendingRecord[]>;
  update(r: PendingRecord): Promise<void>;
  decide(scope: string, id: string, d: 'allow' | 'deny', nowMs: number): Promise<'ok' | 'not_found' | 'already_decided'>;
  decision(id: string): Promise<'allow' | 'deny' | undefined>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}
export type GateResult = { kind: 'none' } | { kind: 'deny'; reason: ApprovalReason; id?: string }
  | { kind: 'release'; id: string; fingerprint: string };
export interface ApprovalGate { check(ctx: CallContext, signal?: AbortSignal): Promise<GateResult>; close(): Promise<void> }
export interface RulesSource { load(): Promise<ApprovalSettings> }
export interface ApprovalsPort { // new ConsoleBackend member `approvals`
  list(): Promise<ApprovalListView>;
  decide(id: string, decision: 'allow' | 'deny'): Promise<ApprovalDecisionView>;
  getSettings(): Promise<ApprovalSettings>;
  setSettings(s: ApprovalSettings): Promise<ApprovalSettings>;
}
```

Console views: `PendingApprovalView { id, alias, tool, resource?, argNames, preview?, state, expiresInMs }`, `ApprovalListView { pending }`, `ApprovalDecisionView { id, decision }`.

`GatewayOptions.approvalGate?`. `decideCall(ctx, identity, authority?, gate?)` runs the gate after every check allowed and before `commit`, so a held call spends no budget.

## Gate algorithm

```ts
async function check(ctx, signal): Promise<GateResult> {
  let s; try { s = await rules.load(); } catch { return refuse('approval_unavailable'); }
  const rule = matchRule(s.rules, ctx.alias, ctx.tool, resourceOf(ctx)); // unreadable resource matches a prefix rule
  if (rule === undefined) return { kind: 'none' };
  let e = byKey.get(keyOf(ctx));
  if (e === undefined) {
    const rec = buildRecord(ctx, rule, s);
    if ((await store.create(rec, s.maxPending)) === 'full') return refuse('approval_queue_full');
    e = { rec }; byKey.set(keyOf(ctx), e); record('requested');
  } else { e.rec = { ...e.rec, state: 'held', holdUntilMs: now() + s.holdMs }; await store.update(e.rec); }
  do {
    if (closed) return finish(e, 'approval_unavailable');
    if (signal?.aborted) return lapse(e, 'approval_aborted');
    const d = await store.decision(e.rec.id).catch(() => 'error');
    if (d === 'error') return finish(e, 'approval_unavailable');
    if (d === 'allow') return consume(e);   // synchronous compare-and-set on e.consumed
    if (d === 'deny') return finish(e, 'approval_denied');
    await sleep(pollMs, signal);
  } while (now() < e.rec.holdUntilMs);
  return lapse(e, 'approval_timeout');      // keeps the record for a retry; a late Allow is read on the retry
}
```

`handleCall`: pass 1 is `decideCall(..., gate)`. On `release` it lists the tool again, reads a fresh lock, and runs pass 2 `decideCall(...)` without a gate, which commits budgets. It forwards only if pass 2 allows and the fingerprint equals the held one; otherwise it denies with the pass 2 reasons or `approval_stale`.

## Data Models

- Config: `approvals` (`ApprovalSettings`, fields optional) and `approvalDir` in `uninvited.config.json`; optional `approvals` in hosted `StoredConfig` (old rows read as no rules).
- Rule `tool` matches `^[A-Za-z0-9_-]{1,64}/([A-Za-z0-9_.-]{1,100}|\*)$`. `resourcePrefix` is an absolute normalized path ending in `/`, matched on whole segments. At most 50 rules. NUL, unknown keys, and out-of-bounds numbers are rejected.
- File store: `<id>.pending.json` and `<id>.decision.json`, both written with `wx`, so a second decision fails as `already_decided`. Startup removes records whose `ownerPid` is dead or whose grace ended.
- Preview (opt-in per rule): at most 16 arguments; a string shows its first 4 characters and its length; token-like or long encoded strings show only the length; other types show the type name.

## Error Handling

| Situation | Result | Reason |
|---|---|---|
| Deny | deny, request removed | `approval_denied` |
| Hold limit, no decision | deny, request kept `lapsed` | `approval_timeout` |
| Queue at `maxPending` | deny, no request | `approval_queue_full` |
| Close, rebuild, restart; store or rules failure | deny | `approval_unavailable` |
| Connection lost during hold | hold abandoned, `lapsed` | `approval_aborted` |
| Fingerprint differs after release | deny | `approval_stale` |
| Identity or authority denies | own reasons, no request | unchanged |

Deny text names alias, tool, and request id only. Events keep their five fields (kinds `approval_requested`, `approval_allowed`, `approval_denied`). Audit adds kind `approval` (id, state, reason) and `approvalId` on the `call` line; the console appends the decision line.

## Testing Strategy

- Property tests (fast-check, `*.property.test.ts`) over an in-process gateway with `InMemoryTransport`, `MemoryApprovalStore`, injected clock and sleep, and a fake upstream that counts forwards.
- Example tests: both stores against one contract suite, route table, local over in-memory transport and `node:http` on 127.0.0.1, hosted with two workspaces, UI with Testing Library and axe. No internet.

## Security Considerations

- Argument values appear only in the opt-in `preview` and the `resource` field of the authenticated approvals list; events, audit lines, and MCP responses never carry them.
- Single use: one `wx` decision file per id and one compare-and-set per entry.
- Task 7.3 proposes security invariants 22 (default deny, single use), 23 (cannot widen), 24 (privacy).

## Dependencies

None added. Uses `node:fs/promises`, `node:crypto`, `node:http`, `normalizeResource` from `@uninvited/authority`, React 19, Vitest 5, fast-check 4.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: A held call is forwarded at most once, and only after an Allow for its id

For any sequence of calls, decisions, clock steps, and retries on one gate, forwards per request id are at most 1, and each forward follows an Allow for that id. A second Allow, a replayed decision, and a call differing in alias, tool, fingerprint, resource, or arguments release nothing extra.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.6, 12.2**

### Property 2: A call without an Allow is denied

For any sequence of matching calls ending in Deny, no decision at the hold limit, gate close, store or rules failure, abort, or a full queue, the call returns the matching reason code, nothing is forwarded, and held plus lapsed requests never exceed `maxPending`.

**Validates: Requirements 2.2, 4.5, 5.1, 5.2, 5.3, 5.4, 6.1**

### Property 3: Approval for one workspace never releases a call in another

For any two workspaces, any calls and decisions across both, and any decision naming the other workspace's id, the Console_API answers `not_found`, the other request stays pending, and none of its calls is released.

**Validates: Requirements 7.2, 7.3, 9.2**

### Property 4: Approval never widens authority

For any call and any change to the tool, pin, invitation, or revocation before or during a hold, the call is forwarded only if both checks allow before the hold and again after the Allow with the held fingerprint. A call denied by either check creates no request.

**Validates: Requirements 2.5, 8.1, 8.2, 8.3**

### Property 5: No output carries argument values or tokens

For any generated argument values and invitation text, no event, audit line, MCP deny result, or console response other than the approvals list contains a value or token. With preview off the list holds names and the resource only; with preview on it adds only the redacted preview.

**Validates: Requirements 3.1, 3.2, 3.3, 10.3, 10.4, 12.1**

### Property 6: Approval settings round trip

For any valid settings, parsing the printed JSON gives equal settings; writing them into any config text leaves other keys unchanged; settings with one defect are rejected with a closed error code.

**Validates: Requirements 1.1, 1.2, 13.1, 13.2, 13.3**
