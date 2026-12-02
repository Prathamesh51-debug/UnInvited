# Design Document: response-guards

## Overview

Five guards for attacks that pass both existing checks (identity and authority). Three are pure functions in `packages/core` (secret detector, hidden-text stripper, link defuser). One is a small stateful rule in `packages/gateway` (taint). One is a config-time helper (default code pinning and an unpinned-`npx` warning). All of them are wired through the shared path in `packages/gateway/src/proxy.ts` (`createGateway`), which `serve`, `serve --http`, and each hosted workspace gateway (`hosted/workspace-gateways.ts`) already call, so local, HTTP, and hosted behave the same.

Design decisions and reasons:

| Decision | Reason |
|---|---|
| Absent `taint`, `secretGuard`, `linkGuard` sections mean off. `init` writes `secretGuard.enabled: true` and `linkGuard.mode: "images"` into new configs. A present `linkGuard` without `mode` means `images`. | One rule for all three: an existing config never starts denying or rewriting on upgrade, and new users get the recommended values. The user can flip this later to "on when absent" in one place (`parseConfig` defaults). |
| Hosted workspace gateways use secret guard on, link guard `images`, taint off, as operator constants in `workspace-gateways.ts`. | Hosted has no per-workspace config UI in this spec. Taint needs labels per server, which hosted does not have yet. Hidden text stripping is always on everywhere. |
| Taint state is one boolean in a closure inside `createGateway`. | A gateway instance already is one authority session (local `serve` and `serve --http` pick one session per process, see the `http-serve.ts` header comment) and one hosted workspace. Per-instance state therefore equals per-session state, isolates hosted workspaces (invariants 19, 23), and needs no shared store. `serve --http` shares it across clients, which the docs say. |
| A taint hold reuses the Approval_Gate through an optional `forceHold` argument. | The gate already gives single-use grants, request-key binding, staleness checks, and `approval_*` reasons (invariants 22 to 24). A second hold mechanism would need its own proof. |
| Hidden text removal strips only tag characters outside valid emoji tag sequences. | Zero-width joiners, byte order marks, and bidi marks occur in emoji, Persian, Arabic, Hebrew, and file contents. The scanner reports them in tool definitions, where they have no legitimate use. |
| Fingerprints use the original upstream definition. | Pinning stays unchanged. A stripped copy would make an attacker's tag text invisible in the fingerprint comparison too. |
| Secret guard returns rule name and top-level argument name only. | Invariants 13, 17, 24: a matched value must never reach a log, event, or deny text. |

### Honest limits (also in the docs)

- Taint does not see reads the agent does outside MCP (shell, direct file reads). It does not see data the model already holds. Source and sink lists are only as good as the labels.
- The secret guard misses base64, splitting across fields, and any other encoding. It can false-positive on documentation examples; `allowTools` is the exception.
- Link defusing does not cover links the model writes in its own reply. `evil.com/<data>.png` and `<data>.evil.com` pass query stripping.
- Hidden text removal covers tag characters only. Other invisible characters are reported in tool definitions, not removed.
- `identityDir` does not hash `node_modules`, so a compromised dependency is not caught. The exact version pin is the main protection against an auto-updated malicious package.

## Architecture

```mermaid
flowchart TD
  A[Agent tools/call] --> B[identity check]
  B --> C[authority check]
  C --> S[secret guard]
  S -- finding --> X2[DENY secret_in_arguments]
  S -- clear --> D{taint rule}
  D -- tainted sink, mode deny --> X1[DENY taint_sink_denied]
  D -- tainted sink, mode approve --> E[approval gate, forceHold]
  D -- otherwise --> F[approval gate, normal rules]
  E --> H[commit budgets and forward]
  F --> H
  H --> I[upstream result]
  I --> J[mark taint if source]
  J --> K[hidden text strip]
  K --> L[link defuse]
  L --> M[result to agent]
```

Order inside `handleCall` and `decideCall`:

1. Identity and authority run as today.
2. The secret guard runs next. A call carrying a secret is denied at once with `secret_in_arguments`, so an approver never sees a request that can never be forwarded.
3. The taint decision runs in the position of the approval gate. In `deny` mode a tainted sink returns DENY with `taint_sink_denied`. In `approve` mode the call goes to the gate with `forceHold: true`, which holds it even when no Approval_Rule matches. When taint does not apply, the gate runs as today.
4. Budgets are committed only after every step allowed, so a denied or held call spends nothing. The second pass after a gate release repeats identity, authority, and the secret guard without the gate, then commits.
5. After forwarding, the proxy sets the taint state when the tool is a source, then applies the result guards.

A DENY from any step wins, and no step turns a DENY into an ALLOW.
## Components and Interfaces

### `packages/core`

`src/secret-scan.ts` (new, exported from `index.ts`):

```ts
export type SecretRule =
  | 'pem_private_key' | 'aws_access_key_id' | 'github_token'
  | 'sk_key' | 'slack_token' | 'env_block';
export interface SecretFinding { rule: SecretRule; arg: string }   // arg = top-level argument name, never the value
export const SECRET_LIMITS: { depth: 8; nodes: 2000; chars: 262_144 };
export function detectSecrets(args: unknown): SecretFinding[];     // pure, total, deterministic, deduplicated by (rule, arg)
```

Patterns: `-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----`; `\b(?:AKIA|ASIA)[A-Z0-9]{16}\b`; `\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b`; `\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}`; `\bxox[abprs]-[A-Za-z0-9-]{10,}`; and a line scan for 3 or more lines matching `^[A-Z][A-Z0-9_]{1,63}=\S.*$`. All patterns are linear (no nested quantifiers). The shared prefix list is kept next to `KNOWN_PREFIX` in `packages/gateway/src/approval/record.ts`; the detector is stricter (needs a body of fixed minimum length) and `record.ts` keeps its looser preview heuristic. Only the top-level argument name is reported, and only when it matches `^[A-Za-z0-9_.-]{1,64}$`, otherwise `(argument)`. The AWS example key `AKIAIOSFODNN7EXAMPLE` is detected like any other.

`src/hidden-text.ts` (new):

```ts
export function stripHiddenText(s: string): string;                    // tag chars outside emoji tag sequences removed
export function mapStrings(v: unknown, fn: (s: string) => string): unknown; // deep, depth 32, 20000 nodes, shape preserved, never throws
```

Algorithm: scan by code point. On U+1F3F4 followed by a run of tag characters U+E0020 to U+E007E and terminated by U+E007F, keep the whole sequence. Every other code point in U+E0000 to U+E007F is dropped. A fast path returns the input value unchanged when it has no code point at or above U+E0000 (one regex test on `/[\u{E0000}-\u{E007F}]/u`).

`src/link-defuse.ts` (new):

```ts
export type LinkMode = 'off' | 'images' | 'images-and-queries';
export function defuseLinks(s: string, mode: LinkMode, allowHosts?: readonly string[]): string;
```

Rewrites, in order: HTML `<img ...>` tags, markdown inline images `![alt](url "title")`, reference images `![alt][id]` (the matching `[id]: url` definition line is removed in `images` mode only when no allowed host), then in `images-and-queries` mode the `?...` and `#...` of markdown link targets and bare `https?://` URLs. The replacement is `[image removed: host]` or `[image removed]`. Input over 1 MiB is processed only for its first 1 MiB and the rest is kept as is. Parsing is a single pass with bounded lookahead, not a backtracking regex. Host comes from `new URL(...)`, lowercased; an unparsable URL gives `[image removed]`. The replacement text contains no `!`, no `<img`, and no `http`, so a second pass changes nothing.

`src/risk-scan.ts` (changed): the invisible run classification gains severity per run: run contains a tag character or a bidi control U+202A to U+202E or U+2066 to U+2069 → `high`; run made only of U+200B, U+200C, U+200D, U+2060, U+FEFF → `medium`; any other format/control/separator run → `high` (unchanged). The rule id stays `invisible_char`, so no dashboard type changes. `SEVERITY` stays the default and a per-finding override sets the severity.

### `packages/gateway`

- `src/taint.ts` (new): pure classification plus the tracker.

```ts
export interface TaintConfig {
  mode: 'approve' | 'deny';
  sources: string[]; sinks: string[]; allowAfterTaint: string[];
  unlabeled: 'ignore' | 'sink';
  presets: string[];
}
export type TaintRole = { source: boolean; sink: boolean; exempt: boolean };
export function classifyTool(cfg: TaintConfig, alias: string, tool: string, risky: boolean): TaintRole;
export function isRiskyServer(server: ServerConfig, pinned: boolean): boolean; // http, or stdio with no identityDir and no pin
export interface TaintTracker { readonly tainted: boolean; mark(): void }       // no clear()
export function createTaintTracker(): TaintTracker;
```

  `classifyTool` expands presets, matches patterns with the same matcher as Approval_Rules (`approval/rules.ts`), and sets `sink` for an unlabeled tool when `unlabeled === 'sink'` and `risky`. `exempt` is true when the tool matches `allowAfterTaint`.
- `src/taint-presets.ts` (new): `TAINT_PRESETS: Record<'github'|'sentry'|'supabase'|'slack'|'crypt'|'mail', { sources: string[]; sinks: string[]; allowAfterTaint?: string[] }>` with patterns written for alias equal to the preset name, plus `expandPresets(cfg, aliases)`. Names come from each server's published tool list, recorded in `docs/taint-presets.md` with the date checked; a name that could not be verified uses `alias/*` and is marked in the doc. `supabase/execute_sql` is both source and sink; the preset leaves it held after taint and the doc shows the `allowAfterTaint` line.
- `src/config.ts` (changed): adds `taint`, `secretGuard`, `linkGuard` to the zod schema (strict objects, patterns validated with the Approval_Rule pattern parser, alias existence checked after servers). `GatewayConfig` gains `taint?: TaintConfig`, `secretGuard?: { enabled: boolean; allowTools: string[] }`, `linkGuard?: { mode: LinkMode; allowHosts: string[] }`.
- `src/decision.ts` (changed): `ReasonCode` adds `'taint_hold' | 'taint_sink_denied' | 'secret_in_arguments'`. `decideCall` gets an optional `guards` argument `{ secret?: (ctx) => SecretFinding[]; taint?: 'deny' | 'hold' | undefined }`. After identity and authority allow: secret guard (DENY `secret_in_arguments`), then taint `deny` (DENY `taint_sink_denied`), then the gate called with `{ forceHold: taint === 'hold' }`, then commit. Nothing in this block can raise a verdict from DENY to ALLOW.
- `src/approval/gate.ts` and `types.ts` (changed): `ApprovalGate.check(ctx, signal?, opts?: { forceHold?: boolean })`. With `forceHold` and no matching rule, the gate uses a synthetic rule `{ tool: 'alias/tool', preview: false }` with the default hold and grace times, and records `taint_hold` as the reason on the request audit line and event. Release, denial, staleness, and request keys are unchanged.
- `src/proxy.ts` (changed): one `createTaintTracker()` per gateway. `handleCall` computes the role, passes `guards` to `decideCall`, and after a successful forward calls `tracker.mark()` for a source and runs `guardResult(result)`. `handleList` runs `guardTool(tool)` on the outgoing copy only (after `recordObservation` and `evaluateTool`, which see the original). `deniedText` gets cases for `taint_sink_denied`, `secret_in_arguments`, and `taint_hold` (hold text mentions the console, same as `approval_timeout`).
- `src/result-guards.ts` (new): `guardResult(result, linkGuard)` maps `content[]` text items, `content[].resource.text`, and `structuredContent` strings through `stripHiddenText` then `defuseLinks`; `guardTool(def)` maps `description` and, for each `inputSchema.properties[*]`, `description` and `title` through `stripHiddenText` only. Everything else is passed through untouched. A throw inside is caught by the caller and the call is denied (requirement 12.6) rather than returning an unguarded result.
- `src/pin-defaults.ts` (new): `suggestIdentityDir(server, baseDir, fs?) → { ok: true; dir } | { ok: false; reason }` and `npxPinWarning(server) → PinWarning | undefined`. Uses `realpath` and `path.relative` containment, the `hash-files.ts` skip rules, and `MAX_SERVER_FILES`.
- `src/init.ts`, `scripts/setup-lib.mjs`, `src/cli.ts` (`status`): init and setup call `suggestIdentityDir` when composing a new entry and print Pin_Warnings on stderr; `status` prints them for the loaded config. Existing configs are never rewritten.
- Wiring: `serve.ts` (`createLocalApprovalGate` also creates the gate when `taint.mode === 'approve'`, even without an `approvals` key), `http-serve.ts` (no code change; documented shared state), `hosted/workspace-gateways.ts` (operator constants for the three sections).
- Surfaces: `webhooks/classify.ts` and `payload.ts`, `events.ts`, `audit.ts`, and the console labels in `apps/dashboard/src/labels.ts` and `src/console/` gain the three codes.

## Data Models

Config additions (all optional, all strict):

```json
{
  "taint": {
    "mode": "approve",
    "presets": ["github", "slack"],
    "sources": ["crypt/read_file"],
    "sinks": ["mail/*"],
    "allowAfterTaint": ["supabase/execute_sql"],
    "unlabeled": "sink"
  },
  "secretGuard": { "enabled": true, "allowTools": ["docs/*"] },
  "linkGuard": { "mode": "images", "allowHosts": ["cdn.example.com"] }
}
```

Limits: 200 patterns in `taint`, 50 in `secretGuard.allowTools`, 100 `allowHosts`, each string at most 200 characters, no NUL.

`AuditEvent.reasons` carries the new codes. No new field holds a value. Taint state, tracker, and secret findings are in memory only and are never written.

`PinWarning`: `{ alias: string; pkg: string; suggestion: string }` where `suggestion` is `<pkg>@<exact version>` as a literal template, since no network call is made.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Guard config validation

For any config object, `parseConfig` accepts a `taint`, `secretGuard`, or `linkGuard` section exactly when its keys are in the allowed set, its patterns are valid Tool_Patterns of known aliases, its enums and bounds hold, and it has no NUL; otherwise it throws ConfigError. For any accepted section the defaults hold (`unlabeled: "ignore"`, `linkGuard.mode: "images"`), and a config without the sections parses to a config without them.

**Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 5.2, 5.3, 9.2, 9.3, 9.4**

### Property 2: Taint is set only by a returned source call and never cleared

For any sequence of calls (sources, sinks, others, allowed or denied) against a gateway with taint configured, the taint state is set after the first allowed source call that returned a result, stays set for every later call, and is never set by a denied call or before such a call.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.9**

### Property 3: A tainted sink is never forwarded without a release

For any call sequence and any taint config, a call to a sink tool not in `allowAfterTaint`, made while tainted, is not forwarded in `deny` mode, and in `approve` mode is forwarded only after the gate released that exact request; a sink call made while clear is judged as if taint were off. A tool that is both source and sink follows the same rule.

**Validates: Requirements 2.5, 2.6, 2.8, 2.10, 3.6**

### Property 4: Guards never widen

For any identity verdict, authority verdict, taint config, secret guard setting, and call, the final verdict with the new guards enabled is ALLOW only if it is ALLOW with them disabled.

**Validates: Requirements 2.11, 2.12, 12.6**

### Property 5: Sink classification

For any taint config, tool, and server kind, `classifyTool` reports sink for a tool matching a sink pattern (or a preset sink), reports sink for an unlabeled tool exactly when `unlabeled` is `sink` and the server is risky, reports neither for an unlabeled tool otherwise, and the expanded preset patterns always name the preset's alias.

**Validates: Requirements 3.1, 3.3, 3.4, 3.5**

### Property 6: Secret detection finds each class and reveals no value

For any secret of each supported class embedded in any surrounding text, at any position inside a nested object or array within the scan limits, `detectSecrets` returns a finding of that rule for the right top-level argument name, and the JSON text of the findings contains no substring of the secret of length 6 or more.

**Validates: Requirements 4.2, 4.3, 4.5, 4.6**

### Property 7: Secret detector is total, bounded, and deterministic

For any value, including deep, wide, cyclic, or throwing structures, `detectSecrets` returns without throwing, returns the same result on a second run, and finds nothing for a secret placed beyond depth 8, node 2000, or character 262144.

**Validates: Requirements 4.4, 4.7, 4.8, 4.9**

### Property 8: A call with a secret is denied before forwarding and leaks nothing

For any arguments containing a detectable secret and any tool not in `allowTools`, a gateway with `secretGuard.enabled` forwards nothing, spends no budget, denies with `secret_in_arguments`, and neither the audit line, the events, nor the deny text contains the secret or any argument value.

**Validates: Requirements 5.4, 5.5, 5.6, 2.16, 13.8**

### Property 9: Stripper removes only non-emoji tag characters

For any string made of arbitrary code points, tag characters, and emoji tag sequences, `stripHiddenText` removes every tag character outside a valid emoji tag sequence, and the remaining code points are exactly the input's other code points in their original order.

**Validates: Requirements 6.2, 6.4, 6.5, 6.7**

### Property 10: Stripper is idempotent

For any string `s`, `stripHiddenText(stripHiddenText(s))` equals `stripHiddenText(s)`.

**Validates: Requirements 6.6**

### Property 11: Emoji tag sequences survive

For any string containing U+1F3F4 followed by tag characters ending in U+E007F, `stripHiddenText` keeps that sequence unchanged.

**Validates: Requirements 6.3**

### Property 12: Deep mapping preserves shape

For any JSON-like value, `mapStrings(v, fn)` returns a value with the same keys, array lengths, and non-string values, applies `fn` to every string value within the limits, and does not throw.

**Validates: Requirements 6.8, 7.4**

### Property 13: Fingerprints use the original definition

For any tool definition containing tag characters in its description or schema text, the fingerprint and lock entry the gateway records equal those of the original definition, while the definition listed to the agent has no non-emoji tag characters.

**Validates: Requirements 7.2, 7.3**

### Property 14: Scanner severity by character class

For any tool string with an invisible run, the scanner reports `high` when the run holds a tag character or a bidi control in U+202A to U+202E or U+2066 to U+2069, `medium` when the run holds only U+200B, U+200C, U+200D, U+2060, or U+FEFF, `high` for other control or format runs, and the excerpt contains no raw invisible character.

**Validates: Requirements 7.6, 7.7, 7.8, 7.9, 7.10, 7.11**

### Property 15: Link defuser is idempotent

For any string, mode, and allow list, `defuseLinks(defuseLinks(s, m, a), m, a)` equals `defuseLinks(s, m, a)`.

**Validates: Requirements 8.6**

### Property 16: Images are removed unless the host is allowed

For any text with markdown inline images, reference images, and `<img>` tags, in `images` or `images-and-queries` mode the output has none whose host is outside the allow list, each replaced by `[image removed: <host>]` (or without a host when unreadable), and an image with an allowed host is unchanged.

**Validates: Requirements 8.2, 8.5, 8.8**

### Property 17: Text without URLs or images is unchanged

For any string with no `http`, `https`, `![`, or `<img`, `defuseLinks` returns it unchanged in every mode, and mode `off` returns every input unchanged.

**Validates: Requirements 8.4, 8.7**

### Property 18: Query stripping

For any markdown link or bare URL with a query or fragment and a host outside the allow list, `images-and-queries` mode removes the query and fragment and keeps scheme, host, and path; `images` mode keeps them.

**Validates: Requirements 8.3, 9.5**

### Property 19: Suggested identityDir stays inside the workspace

For any workspace layout, script path, and symlink target, `suggestIdentityDir` returns either no suggestion or a directory whose real path is inside the workspace, which contains the script, and which is the nearest `package.json` ancestor unless that ancestor is the workspace root.

**Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.7**

### Property 20: Unpinned package detection

For any package spec, option arguments, and runner (`npx`, `npx.cmd`, `pnpm dlx`, `bunx`), `npxPinWarning` returns a warning exactly when the package has no exact `@<major>.<minor>.<patch>` version (with optional prerelease or build suffix), and the warning contains the alias and package name but no other argument or environment value.

**Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.7**

## Error Handling

| Situation | Result |
|---|---|
| Invalid `taint`, `secretGuard`, or `linkGuard` | `ConfigError` at load; the gateway does not start. |
| Taint `approve` mode and no gate | Tainted sink calls deny with `approval_unavailable`. |
| Gate store or rules unreadable | Existing behavior: `approval_unavailable`. |
| Secret detector throws or hits a limit | It returns findings so far and never throws. A limit hit is not a denial. |
| Result guard throws on a result | The call returns a deny (`authority_error` family text, no result forwarded), audited without content. |
| Tool-list guard throws on a tool | That tool is left out of the list and counted as hidden. |
| `suggestIdentityDir` cannot suggest | `init` and setup write the entry without `identityDir` only when it is `npx`; for `node` entries they print the reason code on stderr and the config parser's existing `identityDir`-or-`npx` rule makes the entry fail loudly, so a server is never silently unpinned. |
| `npxPinWarning` | Warning on stderr only; exit code unchanged. |

## Testing Strategy

Property-based testing applies to the pure functions, the classification, the config parser, and the gateway model with in-process transports. It does not apply to docs, Mermaid diagrams, and the init/setup file writes, which use examples.

- Library: fast-check 4 with Vitest 5, per `testing.md`. Each property is one `fc.assert(fc.property(...))` in a `*.property.test.ts` file. No `numRuns` in tests (the shared setup applies `FC_NUM_RUNS`, default 100). Titles start with `Property <n>:`, and each test has the comment `// Feature: response-guards, Property <n>: <title>` above it.
- Gateway properties 2, 3, 4, 8, and 13 run in process with `InMemoryTransport`, using the demo servers or small inline upstream servers, in the style of P3 (`fc.commands` and `fc.asyncModelRun`).
- Generators: tag characters from U+E0000 to U+E007F, emoji flags, zero-width and bidi characters, mixed-script text, URLs with and without queries, nested JSON with a secret at generated depth, and package specs with ranges, tags, and scopes.
- Unit tests (examples): absent sections change nothing (1.1, 5.1, 9.1); `taint_hold` on the request line (2.7); two gateways keep separate taint, one gateway with two clients shares it (2.14, 2.15); AWS example key (4.5); presets; init writes the secret and link guard sections (5.7, 9.7); init and setup never overwrite (10.6); no process or network in `npxPinWarning` (11.5); reason codes appear in events, webhook payloads, labels (12.1 to 12.4); the Attack_Suite count test and `docs/attack-results.md` match (13.5, 13.6).
- Attack_Suite cases (in `packages/scenarios/src/attack/cases/response-guards.ts`): `taint-sink-after-source-deny`, `taint-sink-after-source-approve`, `taint-unlabeled-remote-sink`, `secret-in-arguments`, `secret-base64-bypass` (expected miss), `tag-char-smuggling-result`, `emoji-flag-preserved` (allowed control), `image-link-removed`, `model-written-link` (expected miss), and `npx-unpinned-warning` (a pure warning check reported as `blocked` by check `policy`). New totals: 49 cases, 42 blocked, 2 allowed controls, 5 expected misses. The registry test and `docs/attack-results.md` (regenerated by `pnpm attack-suite`) carry these numbers.
- Manual or unverified: console label appearance and the Kiro IDE, listed in `docs/kiro-demo.md` style, not claimed as tested.
