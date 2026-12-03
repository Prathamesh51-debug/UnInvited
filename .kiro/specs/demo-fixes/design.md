# Design Document

## Overview

This spec covers two kinds of work:

1. **Task 1 (verification only)**: run the project's own build/type/test/attack-suite/secret-scan commands against the uncommitted Codex hardening tree, fix any reproducible failure minimally, and review the diff against the 26 security invariants. No new abstractions; this task only touches whatever file a real failure points to.
2. **Tasks 2-13 (eleven verified bugs)**: each bug is independent and touches a small, named set of files. No shared new module is introduced except where a bug's own fix requires one shared function (B2's normalizer). Each fix gets a regression test placed next to the code it changes, following `testing.md`.

The design is organized by bug, in the order of the task list (Task numbering matches the requirements: Requirement 1 -> Task 1, Requirement 2 -> Task 2, etc., through Requirement 13 -> Tasks 10-13, Requirement 14 -> the final checkpoint).

Language: TypeScript 7 (strict, ES2022, NodeNext), per `tech.md`. All code examples below use TypeScript.

## Architecture

No new packages, services, or cross-package interfaces are introduced. Every fix is local to one or two existing modules:

| Bug | Package(s) | Primary files |
|---|---|---|
| B1 | gateway, dashboard | `packages/gateway/src/hosted/backend.ts`, `packages/gateway/src/console/types.ts`, `apps/dashboard/src/console/hosted/{GatewayPanel.tsx,hostedApi.ts}` |
| B2 | gateway, dashboard | `packages/gateway/src/invitation-spec.ts`, `packages/gateway/src/hosted/backend.ts`, `apps/dashboard/src/console/{InvitationsView.tsx,consoleApi.ts}`, `docs/console.md`, `docs/usage.md` |
| B3 | dashboard | `apps/dashboard/src/console/hosted/GatewayPanel.tsx` |
| B4 | dashboard | `apps/dashboard/src/console/hosted/GatewayPanel.tsx` |
| B5 | gateway, dashboard | `packages/gateway/src/{authority-check.ts,decision.ts,proxy.ts}`, `apps/dashboard/src/console/labels.ts` (or equivalent), scenarios, docs |
| B6 | dashboard | `apps/dashboard/src/console/InvitationsView.tsx` |
| B7 | dashboard-server, core, gateway, dashboard | `apps/dashboard-server/src/hosted/demo.ts`, `packages/core/src/server-identity.ts`, `apps/dashboard/src/console/hosted/GatewayPanel.tsx` |
| B8 | dashboard | `apps/dashboard/src/console/FirstRunChecklist.tsx` |
| G1 | core, scenarios | `packages/core/src/hidden-text.ts`, `packages/core/test/hidden-text.property.test.ts`, `packages/scenarios/src/attack/cases/response-guards.ts` |
| G2 | core, gateway, scenarios | `packages/core/src/secret-scan.ts`, `packages/gateway/src/{proxy.ts,decision.ts}`, `packages/scenarios/src/attack/cases/response-guards.ts` |
| G3 | core, gateway, scenarios | `packages/core/src/link-defuse.ts`, `packages/gateway/src/result-guards.ts`, `packages/scenarios/src/attack/cases/response-guards.ts` |
| Docs | docs, scenarios | `README.md`, `docs/devpost.md`, `docs/post-drafts.md`, `docs/video-script.md`, `docs/kiro-writeup.md`, `docs/attack-results.md` |

## Components and Interfaces

### B1: Demo availability vs. presence

`HostedWorkspaceInfo.demo` currently is `{ present: boolean; changed: boolean }`, where `present` is computed as `demo !== undefined` (the hosted backend's `demo` upstream dependency, which is always defined when the operator wired one in). That tests "does this service feature exist" not "has this workspace added a demo server".

```typescript
// packages/gateway/src/console/types.ts
export interface HostedWorkspaceInfo {
  gatewayUrl: string;
  ephemeral: boolean;
  session: string;
  demo: { available: boolean; present: boolean; changed: boolean };
  quotas: { servers: number; tools: number; invitations: number };
}
```

In `packages/gateway/src/hosted/backend.ts`, `info()` currently returns `demo: { present: demo !== undefined, changed: rec.demoChanged }`. It changes to:

```typescript
const current = await stored();
const hasDemoServer = current.servers.some((s) => s.alias === DEMO_ALIAS); // or equivalent lookup by DEMO_SERVER_URL
// ...
demo: { available: demo !== undefined, present: hasDemoServer, changed: rec.demoChanged },
```

`DemoControls` in `GatewayPanel.tsx` reads `info.hosted?.demo ?? { available: false, present: false, changed: false }` and switches on `present` exactly as it does today (the branch logic is unchanged; only the field that feeds it is corrected). `available` is not currently needed by the UI (the panel is only rendered when `demo` is passed in at all), but is kept on the type because the Hosted_Backend's own "does this service offer a demo" check is a distinct fact worth exposing, and future hosted-mode checks (e.g. disabling the whole demo section when the operator did not configure one) depend on it.

`apps/dashboard/src/console/hosted/hostedApi.ts` does not carry `WorkspaceInfo` itself (that type comes from `@uninvited/gateway/console-types`), so no change is needed there beyond what flows through the shared type; `apps/dashboard/test/hosted-fake.ts` and `hosted-contract.test.ts` are updated to construct and assert the two-field shape.

### B2: Accept `alias/tool` and `alias__tool`

A single normalizer lives in `invitation-spec.ts` (already the shared module for CLI and console parsing):

```typescript
// packages/gateway/src/invitation-spec.ts
const TOOL_KEY_RE = /^([a-z][a-z0-9]{0,15})(?:__|\/)([A-Za-z0-9_.-]{1,100})$/;

/** Accepts `alias/tool` or `alias__tool`; always returns the canonical `alias__tool` form. */
export function normalizeToolKey(raw: string): string {
  const m = TOOL_KEY_RE.exec(raw);
  if (m === null) throw new SpecInputError('tools_invalid');
  return `${m[1]}__${m[2]}`;
}
```

Both backends call `normalizeToolKey` on every tool-key string before constructing an `InviteSpec`/`NarrowSpec` or calling `Authority`. The local backend (wherever it parses `tools` today) and `Hosted_Backend` both route tool-key parsing through `invitation-spec.ts`, so there is exactly one place this regex lives; `authority.ts`'s own `TOOL_ENTRY` is untouched, preserving the authority's narrower contract (the normalizer runs strictly before authority code, never inside it).

The `tools_invalid` message in `consoleApi.ts` and the Invitations form label in `InvitationsView.tsx` both change their copy to `alias/tool or alias__tool` (matching `ApprovalRulesView.tsx`'s own existing `alias/tool or alias/*` pattern in style). `docs/console.md` and `docs/usage.md` are checked for any sentence describing the invitation tool-key form and updated to match.

### B3: Quarantine recovery text

No behavioral change: `ServerStatus` already includes `identity_changed` and tools already stay `quarantined` until re-approved (gateway-pinning, tool-identity). Only the help paragraph in `DemoControls` changes:

```tsx
<p className="cap">
  Approve the demo tools first. Then turn this on: the demo server swaps a tool for a changed copy, and your
  next call is refused with &quot;Not who you invited&quot; because the tool no longer matches what you approved.
  Re-approve the tool in the Tools view to clear the quarantine.
</p>
```

### B4: Changeling checkbox self-unticking

The root cause class is a stale concurrent load: `DemoControls` derives `state` fresh from `info` on every render, but `GatewayPanel.load()` is an async function captured once per render by `useCallback`, and `onChanged` (passed as `load`) is called after `run()`'s own `action()` resolves. If a `load()` triggered earlier (for example, by the `useEffect` on mount) is still in flight when the checkbox's own post-update `load()` call resolves first, the earlier call's `setInfo(i)` can land after the newer one and overwrite the updated `changed: true` with the previous `changed: false`.

The fix sequences loads so a newer one always wins, using a monotonic request counter:

```typescript
// apps/dashboard/src/console/hosted/GatewayPanel.tsx
const loadSeq = useRef(0);
const load = useCallback(async () => {
  const seq = ++loadSeq.current;
  try {
    const [i, e] = await Promise.all([api.info(), api.connectEntries()]);
    if (seq !== loadSeq.current) return; // a newer load finished first; drop this stale result
    setInfo(i);
    setEntries(e);
    setError('');
  } catch (err) {
    if (seq !== loadSeq.current) return;
    setError(describeError(err));
  }
}, [api]);
```

This directly implements Requirement 5's acceptance criteria: the checkbox always reflects the most recently *resolved* load whose sequence number is still current, so an older in-flight response can never overwrite a newer one. The checked value itself (`state.changed`) is unchanged — it already comes straight from `info.hosted.demo.changed` on every render, so once a non-stale `info` lands, the checkbox renders correctly.

### B5: `budget_exhausted` reason code

```typescript
// packages/gateway/src/decision.ts
export type ReasonCode =
  | 'ok'
  // ... existing members ...
  | 'authority_denied'
  | 'budget_exhausted'
  | 'authority_error'
  // ... rest unchanged
```

```typescript
// packages/gateway/src/authority-check.ts
export async function spend(
  store: UsageStore,
  budgets: ReadonlyArray<{ revocationId: string; maxCalls: number }>,
): Promise<ReasonCode | undefined> {
  const outcome = await spendBudgets(store, budgets);
  if (outcome === 'ok') return undefined;
  return outcome === 'exhausted' ? 'budget_exhausted' : 'authority_denied';
}
```

`spendBudgets` itself (the three-way `'ok' | 'exhausted' | 'error'` function) is untouched; only its gateway-facing wrapper `spend` changes its mapping. `decision.ts`'s `decideCall`, when `commit()` returns a `ReasonCode`, already uses whatever `spend` returns directly (see the `commit` handling block), so no change is needed there beyond the type union.

`proxy.ts`'s `deniedText` gets one more case alongside its existing reason-to-text table:

```typescript
case 'budget_exhausted':
  return `UnInvited denied ${name}: its invitation has used up its call budget.`;
```

The dashboard's reason-code label map (wherever `authority_denied`'s label lives, e.g. `apps/dashboard/src/labels.ts`) gets a parallel entry for `budget_exhausted`. `packages/scenarios/src/attack/cases/budget-network-input.ts` (the only case file with a budget-exhaustion scenario, per `authority_denied` reason: 'authority_denied'` appearing there) is checked and its expected reason updated to `budget_exhausted` where the scenario exhausts a declared budget rather than hitting a store error. `docs/attack-results.md` is regenerated only if that case's row changes; any reason-code table in `docs/` (e.g. `docs/approval.md`'s or a dedicated reasons list) gets the new code added.

### B6: Hosted "keep token" option

```tsx
// apps/dashboard/src/console/InvitationsView.tsx
{!hosted && (
  <label className="check">
    <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
    Keep this token (saves a copy on this machine so the console can narrow it later)
  </label>
)}
```

`InvitationsView` already needs to know whether it is hosted (to disable the stdio-only affordances or similar); a `hosted: boolean` prop is threaded in from `ConsoleApp`/`HostedConsoleApp` if not already present. When `hosted` is true, `keep` is never set to `true` by the form (B6 only hides the input; the `CreateInvitation.keepToken` field already gets dropped server-side per invariant 21, so sending `false` or omitting it is safe either way).

The post-creation message that currently assumes "a copy is saved in a file only you can read" is changed to read the server's own answer:

```tsx
const created = await api.createInvitation(input);
// ...
onCreated(created.token, created.view.tokenKept);
```

wherever `onCreated`'s consumer renders the "is saved" sentence, it switches on the passed `tokenKept` boolean instead of the local `keep` state variable that was passed in before.

### B7: Hosted Changeling identity-level mismatch

`createDemoUpstream().connect(changeling)` calls `handle.triggerDescriptionChange()` *before* `handle.server.connect(serverSide)`, i.e. before the gateway's client ever lists tools for this connection. The gateway's per-server identity (`serverIdentity` in `server-identity.ts`, `kind: 'remote'`) hashes `{ v: 1, kind: 'remote', url, toolFingerprints }` — the full sorted list of the server's current tool fingerprints. Because the changed description is already in place at the very first `tools/list`, *every* tool fingerprint for this connection reflects the post-change server, so the remote-identity hash differs from the one pinned for the unchanged server as a whole, not just the one tool's fingerprint. The local `changeling-swap` scenario (if it changes the tool after the first listing, mid-session) instead produces a tool-level `tools/list_changed` diff against an already-pinned identity, which is the scenario the console's tool-diff view is built for.

Given this, changing *when* the hosted demo flips (after the client's first connection, rather than before) would make the hosted Changeling match the local scenario's shape: connect unchanged, let the gateway's client list and the console pin identity and tools, and only then call `triggerDescriptionChange()` and have the gateway re-list. This requires the demo connection to stay open across the flip (it already is a long-lived `InMemoryTransport` pair once connected) and the flip to be driven by the existing `PUT /api/ws/demo/changeling` call rather than by `connect`'s argument.

```typescript
// apps/dashboard-server/src/hosted/demo.ts
export function createDemoUpstream(): HostedDemo {
  let handle: Awaited<ReturnType<typeof createCryptFilesServer>> | undefined;
  return {
    async connect(): Promise<Transport> {
      handle = await createCryptFilesServer();
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await handle.server.connect(serverSide);
      return clientSide;
    },
    setChangeling(changed: boolean): void {
      if (changed) handle?.triggerDescriptionChange();
      // handle.server emits notifications/tools/list_changed itself (DR-2), which the
      // gateway's existing re-list-and-diff path already consumes.
    },
  };
}
```

This is a design-level option; Task 8 first investigates (Requirement 8.1) and only applies this restructuring if it does not weaken detection (Requirement 8.2) — in particular, the hosted demo server would need to persist its connection across the changeling toggle, which the `HostedDemo` interface and its caller in `Hosted_Backend` must support without creating a second, duplicate "add demo server" code path. If that restructuring turns out to be unsafe within this spec's scope (for example, if the gateway's upstream-connection lifecycle assumes a server never needs a second explicit re-list signal outside its own polling/notification path), the fallback is Requirement 8.3: change only the deny message text to direct the user to the Tools view, without claiming a tool-level diff is shown where it is not.

### B8: Checklist text

```tsx
// apps/dashboard/src/console/FirstRunChecklist.tsx
{ id: 'mapped', done: progress.mapped, text: 'Map a resource argument to at least one tool (Tools tab)' },
```

`progress.mapped`'s computation (`perServer.some((p) => p.mapped)`) is unchanged; only the label is corrected to match it.

### G1: Hidden-text guard — only real flag bodies survive

```typescript
// packages/core/src/hidden-text.ts
const ALLOWED_TAG_BODIES = new Set(['gbeng', 'gbsct', 'gbwls']);

function tagBody(cps: readonly string[], start: number, end: number): string {
  // start..end (exclusive) are tag characters in TAG_SPEC_MIN..TAG_SPEC_MAX; each decodes to
  // one ASCII character by subtracting 0xE0000.
  let out = '';
  for (let k = start; k < end; k++) out += String.fromCharCode(((cps[k] as string).codePointAt(0) as number) - TAG_MIN);
  return out;
}
```

Inside `stripHiddenText`'s existing loop, once a run is found `terminated && validBody && bodyLen > 0`, the body is decoded and checked against `ALLOWED_TAG_BODIES` before being kept:

```typescript
if (terminated && validBody && bodyLen > 0 && ALLOWED_TAG_BODIES.has(tagBody(cps, i + 1, j))) {
  out += cps.slice(i, j + 1).join('');
  i = j;
} else {
  out += ch; // keep the flag, drop the tag run (and its cancel tag, if any)
  i = terminated ? j : j - 1;
}
```

This is strictly narrower than today's rule (which keeps *any* well-formed run of `TAG_SPEC_MIN..TAG_SPEC_MAX` characters terminated by `TAG_CANCEL`): a well-formed run whose body is not `gbeng`, `gbsct`, or `gbwls` is now stripped exactly as a malformed run already is.

### G2: Secret scan — deny on truncation

`detectSecrets` already tracks whether it stopped early; the design adds an explicit `truncated` flag to its return value rather than inferring it from the findings shape, so callers can fail closed precisely when scanning was incomplete, independent of whether a pattern happened to be found first:

```typescript
// packages/core/src/secret-scan.ts
export interface SecretScanResult {
  findings: SecretFinding[];
  /** True when SECRET_LIMITS (chars, nodes, or depth) stopped the scan before it finished. */
  truncated: boolean;
}

export function detectSecrets(value: unknown): SecretScanResult {
  // existing traversal, setting `truncated = true` at each of the three limit-check sites
  // instead of silently `return`ing/`break`ing with nothing recorded.
}
```

`packages/gateway/src/proxy.ts` / `decision.ts`'s `guards.secret` callback (typed `(ctx: CallContext) => ReadonlyArray<unknown>` today) is widened to also signal truncation, so `decideCall`'s existing `found = guards.secret(ctx).length > 0` becomes `found = result.findings.length > 0 || result.truncated` while the guard is enabled. When the secret guard is disabled, this callback is never installed (unchanged), so Requirement 11.4 holds structurally.

### G3: Link defuser — deny on overflow

`defuseLinks` is left untouched (it stays linear and keeps processing only `MAX_CHARS`/`WORK_BUDGET` worth of input, by design, since a single call must stay bounded). The fail-closed decision moves to the caller, `guardResult` in `result-guards.ts`, which is given a cheap way to detect "would this input exceed what the defuser can fully process":

```typescript
// packages/core/src/link-defuse.ts
export function exceedsLinkDefuseLimits(s: string): boolean {
  return s.length > MAX_CHARS;
}
```

`WORK_BUDGET` exhaustion is harder to predict ahead of the scan without running it, so `defuseLinks` itself is extended to report whether it stopped early, mirroring G2's approach:

```typescript
export interface LinkDefuseResult {
  text: string;
  /** True when MAX_CHARS or WORK_BUDGET stopped full processing. */
  truncated: boolean;
}

export function defuseLinksChecked(s: string, mode: LinkMode, allowHosts?: readonly string[]): LinkDefuseResult {
  // wraps the existing defuseLinks body; sets truncated = s.length > MAX_CHARS, and additionally
  // when `limitFor` returns `from` unchanged (budget exhausted) at least once during the scan.
}
```

`guardResult` calls `defuseLinksChecked` instead of `defuseLinks` when the link guard is enabled, and when `truncated` is true, the caller (`proxy.ts`'s result-handling path) denies the call instead of forwarding the partially-defused text — mirroring how a throw inside `guardResult` is already caught and denied per the response-guards design (requirement 12.6 there). When the link guard is disabled, `guardResult` does not call `defuseLinksChecked` at all, so Requirement 12.3 holds structurally.

### G1-G3 attack cases

Each fix gets one new named case in `packages/scenarios/src/attack/cases/response-guards.ts`, following the existing file's pattern (a case object with an id, a scripted call, and an `outcome(result, [expectedReason])` assertion):

- `hidden-text-fake-flag`: a tool result containing `U+1F3F4` followed by tag characters decoding to a non-flag body (e.g. `xxxxx`) followed by `U+E007F`; expects the fake body to be stripped from the forwarded content.
- `secret-scan-truncated`: arguments sized or nested to hit `SECRET_LIMITS.chars` (or `.nodes`/`.depth`) with a plausible secret placed just past the limit; expects `secret_in_arguments`.
- `link-defuse-overflow`: a tool result whose text exceeds `MAX_CHARS`, with an image markdown construct placed in the tail; expects the call denied rather than forwarded with an unprocessed image link.

## Data Models

No persisted data model changes. `HostedWorkspaceInfo.demo` gains one boolean field (`available`); `ReasonCode` gains one string-literal member (`budget_exhausted`); `detectSecrets` and the new `defuseLinksChecked` change their return shape from a bare array/string to a small result object — both are internal `@uninvited/core` APIs with a small number of call sites inside `@uninvited/gateway`, enumerated in Component Design above.

## Error Handling

Every new failure mode in this spec resolves to an existing `ReasonCode` (`budget_exhausted` is new; `secret_in_arguments` and the generic deny path for the link guard are existing codes reused). No new `ConsoleError` codes are introduced. Per Requirement 14.2, anywhere a check in this spec cannot determine an outcome confidently (a truncated secret scan, an oversized or budget-exhausted link-defuse pass), the call or result is denied rather than allowed, consistent with invariants 10, 11, and the response-guards design's existing "throw inside a guard denies" rule.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Demo presence reflects only this workspace's stored config

For any combination of whether the service offers a Demo_Server feature (`available`) and whether this workspace's stored server list contains a server at `DEMO_SERVER_URL`, `Hosted_Backend.info().hosted.demo.present` equals the latter and never depends on the former.

**Validates: Requirements 2.4**

### Property 2: Tool-key normalization is total and idempotent on its accepted domain

For any alias matching `SERVER_RE` and any tool name matching `TOOL_RE`, normalizing the `alias/tool` form and normalizing the already-canonical `alias__tool` form both succeed and produce the identical canonical string; for any string matching neither the `alias/tool` nor the `alias__tool` pattern, normalization rejects it with `tools_invalid`.

**Validates: Requirements 3.1, 3.3, 3.4**

### Property 3: The checkbox always reflects the most recently resolved load

For any sequence of `GatewayPanel` load calls that resolve in an order different from the order they were started, the rendered Changeling checkbox state after all pending loads settle equals the `demo.changed` value of whichever load call was *started* last, never an earlier-started call's value.

**Validates: Requirements 5.1, 5.2, 5.3**

### Property 4: Budget exhaustion and store errors map to distinct, stable reason codes

For any sequence of declared per-block budgets and any usage-store behavior (increments succeeding up to each `maxCalls`, or throwing), `spend()` returns `budget_exhausted` whenever `spendBudgets` would return `'exhausted'`, and returns `authority_denied` whenever `spendBudgets` would return `'error'`, and returns `undefined` whenever `spendBudgets` would return `'ok'`.

**Validates: Requirements 6.2, 6.3**

### Property 5: The confirmation message depends only on the server's reported `tokenKept`

For any requested `keepToken` value and any server-returned `tokenKept` value, the invitation-creation confirmation message's claim about whether a token copy was saved matches `tokenKept` and is independent of the requested value.

**Validates: Requirements 7.2**

### Property 6: Only the three real flag bodies survive hidden-text stripping

For any syntactically well-formed Unicode tag-character run (started by U+1F3F4, a non-empty body of characters in U+E0020-U+E007E, terminated by U+E007F) whose decoded body is not `gbeng`, `gbsct`, or `gbwls`, `stripHiddenText` removes the tag run and keeps only the preceding U+1F3F4; for any malformed or unterminated run, `stripHiddenText`'s behavior is unchanged from its current (already-correct) stripping; for each of the three real flag sequences, `stripHiddenText` is the identity.

**Validates: Requirements 10.1, 10.2, 10.4**

### Property 7: The secret guard denies exactly when a secret is found or the scan is incomplete

For any arguments value and any `SECRET_LIMITS`-respecting or `SECRET_LIMITS`-violating shape, while the secret guard is enabled, the call is denied with `secret_in_arguments` if and only if `detectSecrets` reports at least one finding or reports `truncated: true`; while the secret guard is disabled, no call is denied for this reason regardless of the arguments' shape.

**Validates: Requirements 11.1, 11.2, 11.4**

### Property 8: The link guard denies exactly when defusing could not fully process the text

For any tool-result text, while the link guard is enabled, the result is denied if and only if the text's length exceeds `MAX_CHARS` or `defuseLinksChecked` reports `truncated: true` for a work-budget-exhausting construction within `MAX_CHARS`; while the link guard is disabled, no result is denied for this reason regardless of the text's length or shape.

**Validates: Requirements 12.1, 12.2, 12.3**

## Testing Strategy

Unit/example tests cover: B1's four WorkspaceInfo/DemoControls states, B3's and B8's text assertions, B4's scripted fake-backend sequence, B5's `deniedText`/label lookups, B6's hosted/non-hosted rendering, B7's investigation-driven fix or message text, and one attack-case example per G1/G2/G3 (Requirement 13.1-13.3). Property tests (fast-check, `FC_NUM_RUNS` from `testing.md`) cover Properties 1-8 above, each tagged `Property N: <title>` and annotated `// Feature: demo-fixes, Property N: <title>` per the testing steering file. Property 3 (B4) and Properties 7-8 (G2/G3) need controllable async timing or size/shape generators; Property 3 uses deferred promises resolved in a fast-check-generated order, and Properties 7/8 use fast-check generators that construct arguments/text at, just under, and just over each limit (`SECRET_LIMITS.chars/.nodes/.depth`, `MAX_CHARS`, and a `WORK_BUDGET`-exhausting construct) alongside ordinary small inputs. Task 1's verification work is not property-testable; it is checked by actually running the Verification_Suite commands and reading their output.
</text>
