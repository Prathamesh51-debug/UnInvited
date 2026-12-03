# Design Document: authority

## Overview

This spec adds check 2 ("Authority") to the gateway. An invitation is a Biscuit token. The root key signs a root invitation (`invite`), any holder can append one block that only removes authority (`narrow`), and the gateway checks the token on every `tools/call` (`authorize`) in addition to the pinned-identity check. A call passes only if both checks allow it. The spec also adds resource-path normalization (red-team S1, property NORM), session binding (S2), a root-key store in `~/.uninvited/`, a safe Biscuit loader that keeps stdout clean (DR-3), the per-tool resource mapping in `uninvited.config.json`, and the CLI commands `invite`, `narrow`, and `check`.

Not in this spec: the `uninvited_narrow` MCP tool (it will call `narrow` and bind the child token with `session`), HTTP transport, scripted multi-agent scenarios, the dashboard, the LLM mode, the `PreToolUse` guard, the Kiro Power. Choices made without asking are in "Decisions". Code is TypeScript.

## Architecture

```mermaid
graph TD
    AGENT["Agent (Kiro)"] -->|"stdio MCP"| PROXY
    subgraph GW["@uninvited/gateway"]
        PROXY["proxy.ts"] --> DECIDE["decision.ts: identity check AND authority check"]
        DECIDE --> ACHK["authority-check.ts: mapping, token, session"]
        SERVE["serve.ts"] --> SETUP["setupAuthority (before stdio connect)"]
        CLI["cli.ts: invite / narrow / check"]
    end
    subgraph AUTH["@uninvited/authority (new)"]
        LOADER["biscuit-loader.ts: only dynamic import"]
        NORM["normalize.ts (pure)"]
        CORE2["authority.ts: invite, narrow, authorize"]
        KEYS["keystore.ts"]
    end
    ACHK --> CORE2
    CLI --> CORE2
    CLI --> KEYS
    SETUP --> LOADER
    CORE2 --> NORM
    CORE2 --> LOADER
    LOADER -.->|"import()"| BW["@biscuit-auth/biscuit-wasm 0.6.0"]
```

New: `packages/authority/` (`@uninvited/authority`: `src/{biscuit-loader,normalize,authority,keystore,index}.ts`, `test/`). Changed in gateway: `config.ts`, `decision.ts`, `audit.ts`, `proxy.ts`, `serve.ts`, `cli.ts`, `index.ts`, new `authority-check.ts`, `package.json`, `vitest.config.ts`, `tsconfig.json`, `uninvited.config.json`, README. `@uninvited/core` is unchanged.

## Where Biscuit lives (decision)

**Option B: a new package `@uninvited/authority`.** Reasons:
- Core stays a zero-dependency package (`fingerprint`, `canonicalize`, `serverIdentity`, `combineVerdicts`). A WASM dependency in core would make every core consumer, including the CLI `fingerprint` command, load Biscuit.
- The gateway hygiene test bans Biscuit imports in gateway `src/`. With Option B the gateway imports only `@uninvited/authority`, and that package has no static runtime import of Biscuit, so importing the gateway never prints `biscuit-wasm loading`.
- Option A would need the same loader and the same hygiene rule inside core, with no package boundary to enforce it.

**Safe loading.** `biscuit-loader.ts` is the only file that names `@biscuit-auth/biscuit-wasm` at runtime, through one cached `import()`:

```ts
export type BiscuitModule = typeof import('@biscuit-auth/biscuit-wasm');   // type position only
export class LoaderError extends Error {}
export function loadBiscuit(): Promise<BiscuitModule>;   // cached promise; rejects with LoaderError
```

While the import runs, `loadBiscuit` saves `console.log` and `process.stdout.write`, points both at stderr, awaits the import, and restores both in `finally`. The second redirect is a safety net, because DR-3 says the start function may log without going through `console.log`. This is safe because the gateway calls it in `serve` before `connect(StdioServerTransport)`, so no JSON-RPC bytes are in flight. Enforcement:
- Authority hygiene test: no runtime static import of the Biscuit package in authority `src/` (`import type` is erased and allowed), and `import('@biscuit-auth/biscuit-wasm')` only in `biscuit-loader.ts`.
- Gateway hygiene test (tightened): no mention of the Biscuit package in any form in gateway `src/`, plus the existing stdout bans.
- In-process tests: spy on `process.stdout.write`, load Biscuit and start a gateway through `setupAuthority`; zero stdout writes, and the noise reaches stderr.
- Child-process test: a fresh `node` imports the built authority package and calls `createAuthority()`; stdout is empty. If a future Biscuit release writes to stdout by a route the redirect misses, this test fails and Biscuit moves to a separate process (DR-3).

## Components and Interfaces

### Normalization (`normalize.ts`, pure)

```ts
export type ResourceReason = 'not_absolute' | 'too_long' | 'control_char' | 'backslash' | 'encoded_separator' | 'dot_segment' | 'empty_segment';
export type NormalizeResult = { ok: true; path: string } | { ok: false; reason: ResourceReason };
export const MAX_RESOURCE_LENGTH = 1024;
export function normalizeResource(input: string): NormalizeResult;
export function normalizePrefix(input: string): NormalizeResult;   // same rules, and the path must end with '/'
```

Checks, first match wins: length over 1024 `too_long`; any of U+0000 to U+001F or U+007F `control_char`; any `\` `backslash`; `%2f`, `%5c`, `%2e`, or `%25` in any letter case `encoded_separator` (this closes `%2F`, `%5C`, `%252F`); not starting with `/` `not_absolute`; split on `/`, then any segment equal to `.` or `..`, or made only of dots and spaces (Windows trims them), `dot_segment`; an empty segment other than the one after a single trailing `/`, `empty_segment`. The function **rejects and never rewrites**, so `path` is the input unchanged and the gateway forwards exactly what was checked (no check-versus-use gap). A resource and the prefix directory itself differ: prefix `/case/42/` allows `/case/42/a.md` and `/case/42/` but not `/case/42` or `/case/420/x`, because every prefix must end in `/`.

### Biscuit authority (`authority.ts`)

```ts
export interface InviteSpec { tools: readonly string[]; resourcePrefixes: readonly string[]; expiresAt: Date;
                              session?: string; fingerprints?: Readonly<Record<string, string>> }
export interface NarrowSpec { tools?: readonly string[]; resourcePrefixes?: readonly string[]; expiresAt?: Date;
                              fingerprints?: Readonly<Record<string, string>>; session?: string; delegatedTo?: string }
export interface AuthzRequest { server: string; tool: string; resource: string; fingerprint?: string; session?: string; now: Date }
export type AuthorizeReason = 'ok' | 'logic' | 'error' | 'resource_invalid' | 'request_invalid';
export interface AuthorizeResult { verdict: 'ALLOW' | 'DENY'; reason: AuthorizeReason; detail?: string; matchedPolicy?: number; blocks: number }
export class InvitationError extends Error { code: InvitationErrorCode }   // 'tools_invalid' | 'prefix_invalid' | 'expiry_invalid' | 'fingerprint_invalid' | 'session_invalid' | 'spec_empty' | 'token_invalid' | 'too_many'
export interface Invitation { readonly raw: Biscuit; readonly blocks: number }   // Biscuit is an `import type`

export interface Authority {
  invite(rootKey: PrivateKey, spec: InviteSpec): Invitation;
  narrow(token: Invitation, spec: NarrowSpec): Invitation;                 // one new block; the input stays usable
  authorize(token: Invitation, request: AuthzRequest): AuthorizeResult;    // never throws
  serialize(token: Invitation): string;                                    // URL-safe base64
  parse(text: string, rootPublicKey: PublicKey): Invitation;               // verifies signatures; InvitationError 'token_invalid'
  readonly biscuit: BiscuitModule;                                         // for the key store and tests
}
export async function createAuthority(o?: { now?: () => Date; limitMicros?: number }): Promise<Authority>;
// awaits loadBiscuit(), then all calls are synchronous; limitMicros (default 1_000_000) exists so a test can force a timeout
```

The spec's `invite(rootKey, ...)`, `narrow(token, ...)`, and `authorize(token, request)` are methods on `Authority` so that they share the one loaded module. Tool names are the upstream's bare names with the server alias: `tools` entries are `alias__tool` (the gateway's Prefixed_Name, split with the gateway's rule; the authority package has its own copy of the split because it cannot import the gateway). Validation: tool entry `^[a-z][a-z0-9]{0,15}__[A-Za-z0-9_.-]{1,100}$`; session `^[A-Za-z0-9_-]{8,64}$`; fingerprint `^sha256:[0-9a-f]{64}$`; prefixes pass `normalizePrefix`; at most 64 tools, 16 prefixes, 64 fingerprints; `expiresAt` in the future and at most 365 days ahead of `now` (from `createAuthority({ now })`, default `new Date()`); `narrow` with no field set is `spec_empty`.

### Datalog shape

Request values and token values reach Datalog **only as bound parameters** (invariant 10): code text is a constant string with `{name}` placeholders and values go in the parameter map of `addCodeWithParameters(code, params, {})`, the call the `` `${v}` `` template tags make (E1), with an empty scope-parameter map. That also keeps `ed25519/` strings from being parsed as keys. Task 1.1 verifies the method is callable and that a JS integer binds as an integer; if not, integers are passed as `BigInt`. Time is integer epoch seconds (`Math.floor(ms / 1000)`).

Root invitation, authority block (trusted: only the root key can write it):

```text
right("crypt", "read_file");  ...      // one per tool in spec.tools
prefix("/case/42/");  ...              // one per prefix; tools x prefixes is a cross product
bound_fp("crypt", "read_file", "sha256:...");  ...     // only when spec.fingerprints is set
check if time($t), $t < <expiresAtSeconds>;
check if session("<id>");                                         // only when spec.session is set
check if current_fp($a, $tool, $f), bound_fp($a, $tool, $f);       // only when spec.fingerprints is set
```

Narrowing block (facts here are block-local and untrusted for policies; names differ from the root's, so a block cannot satisfy a root rule):

```text
allow_tool("crypt", "read_file"); ...   check if server($a), tool($t), allow_tool($a, $t);       // when tools set
allow_prefix("/case/42/"); ...          check if resource($r), allow_prefix($p), $r.starts_with($p);  // when resourcePrefixes set
allow_fp("crypt", "read_file", "sha256:..."); ...   check if current_fp($a, $t, $f), allow_fp($a, $t, $f);   // when fingerprints set
check if time($t), $t < <expiresAtSeconds>;                       // when expiresAt set
check if session("<id>");                                         // when session set
delegated_to("<label>");                                          // informational, no check
```

A block holds only checks and its own facts, so adding a block can only reject more requests. The fingerprint check in a narrowing block restricts the token to the listed (tool, fingerprint) pairs: a tool not listed no longer passes. In the root, the fingerprint check applies to every call, so a root with `fingerprints` covers only the bound tools. This ties an invitation to one approved version of a tool: after the tool changes, its fingerprint no longer matches and the invitation stops working as well as the pin.

Authorizer, built per request (all values bound as parameters; `session(...)` and `current_fp(...)` lines are added only when the request supplies them):

```text
server({a}); tool({t}); resource({r}); time({sec}); session({s}); current_fp({a}, {t}, {f});
allow if right($a, $t), server($a), tool($t), prefix($p), resource($r), $r.starts_with($p);
deny if true;
```

`authorize` order: validate the request fields (`^[a-z][a-z0-9]{0,15}$` server, tool charset, session and fingerprint patterns; any value starting with `ed25519/` is `request_invalid`), then `normalizeResource` (`resource_invalid`, Biscuit not called), then build and run with `authorizeWithLimits({ max_time_micro: 1_000_000 })` (first call about 22 ms, R11). A thrown plain object with `FailedLogic.Unauthorized` or `FailedLogic.NoMatchingPolicy` is `logic`; every other thrown value is `error`; the function never throws. `detail` is a short code, or the thrown value as JSON cut to 300 characters; it never contains a token. `blocks` is the token's block count minus the authority block.

### Key store (`keystore.ts`)

```ts
export class KeyStoreError extends Error { code: 'perms' | 'acl' | 'corrupt' | 'missing' }
export function defaultKeyDir(): string;                                    // path.join(os.homedir(), '.uninvited'); only the CLI and serve call it
export async function loadOrCreateRootKey(b: BiscuitModule, dir: string): Promise<{ privateKey: PrivateKey; publicKey: PublicKey; created: boolean }>;
export async function loadRootPublicKey(b: BiscuitModule, dir: string): Promise<PublicKey>;   // reads root.pub only; 'missing' if absent
```

Files in `dir`: `root.key` (private key text) and `root.pub` (public key text). Create order: make the directory (`0700` on POSIX), restrict it, then stage each file with flag `wx` and mode `0600` before publishing `root.key` and `root.pub`. The directory must support same-directory hard links. A concurrent initializer loads the winning private key rather than replacing it. On POSIX every load checks the directory mode has no group or other bits and the file mode is `0600`; looser permissions throw `perms` and return no key. On Windows creation runs `icacls "<dir>" /inheritance:r /grant:r "<DOMAIN\user>:(OI)(CI)F"` through `execFile` (no shell; the user comes from `whoami`), and a nonzero exit throws `acl` before any key is written. Windows does not re-verify the ACL on load (documented limitation). Errors never contain key text. The gateway reads `root.pub` only, so the running gateway never loads the private key. Every function takes `dir` explicitly; tests pass a temp directory and never call `defaultKeyDir`.

### Gateway: config (`config.ts`)

```json
{ "version": 1, "authority": "required",
  "resources": { "crypt": { "read_file": { "arg": "path" }, "list_files": { "arg": "prefix" } },
                 "mail":  { "send_export": { "arg": "path" } } },
  "servers": [ "..." ] }
```

Strict zod additions: `authority: 'required' | 'off'`, default `'required'`; `resources`: record of alias (must name a configured server) to record of upstream tool name (1 to 100 characters, charset above) to `{ arg }` (strict, `arg` matches `^[A-Za-z_][A-Za-z0-9_]{0,63}$`), default `{}`. `GatewayConfig` gains `authority` and `resources`. Each mapped argument must hold the resource path as a string; a tool whose resource is not a path cannot be mapped and so stays denied while authority is required.

### Gateway: decision, check, and audit

`decision.ts`: `ReasonCode` gains `token_missing`, `token_invalid`, `tool_unmapped`, `resource_missing`, `resource_invalid`, `authority_denied`, `authority_error`, `authority_unavailable`. `CallContext` gains `fingerprint?: string`. `CheckResult` gains `authority?: { verdict; reason: ReasonCode; blocks?: number }`. In `decideCall`, a throwing identity check still gives `identity_error`, and a throwing authority check gives `authority_error`; `decideCall` copies the first `authority` detail.

`authority-check.ts`:

```ts
export interface AuthorityDeps { authority: Authority; rootPublicKey: PublicKey; resources: GatewayConfig['resources'];
                                 getToken: () => string | undefined; session: string; now: () => Date }
export function createAuthorityCheck(d: AuthorityDeps): AuthorityCheck;
export function denyAllAuthority(reason: 'authority_unavailable'): AuthorityCheck;
export async function setupAuthority(config: GatewayConfig, o: { env: NodeJS.ProcessEnv; keyDir: string; now?: () => Date }):
  Promise<{ check: AuthorityCheck; session: string } | undefined>;   // undefined when authority is 'off'
```

The check runs in this order, first failure wins: no mapping for `(alias, tool)` gives `tool_unmapped`; `args[mapping.arg]` is not a string gives `resource_missing`; `getToken()` is undefined or empty gives `token_missing`; token over 16 KiB, unparsable, or failing the signature check gives `token_invalid` (the last parse result is cached by token text); then `authorize({ server: alias, tool, resource, fingerprint: ctx.fingerprint, session, now })` maps `ok` to ALLOW, `resource_invalid` to `resource_invalid`, `logic` to `authority_denied`, and `error` or `request_invalid` to `authority_error`.

`setupAuthority`: returns undefined when `config.authority` is `off`. Otherwise it calls `createAuthority()` (safe load) and `loadRootPublicKey`; any failure writes one stderr line without secrets and returns `denyAllAuthority('authority_unavailable')` with a fresh session. Token: `env.UNINVITED_TOKEN`, read once. Session: `env.UNINVITED_SESSION` when it matches the session pattern, else 16 random bytes in hex, printed once to stderr.

`proxy.ts`: `handleCall` puts `fingerprint` in the `CallContext`. When `config.authority` is `required` and `opts.authority` is undefined, the gateway uses `denyAllAuthority('authority_unavailable')`, so forgetting to wire the check cannot fail open. A given `opts.authority` always runs, also when the config says `off`. `finish` and the ALLOW event write the `authority` detail. The denied text for `token_missing` is `UnInvited denied crypt__read_file: no invitation (set UNINVITED_TOKEN in the gateway environment)`; other authority reasons use the existing `UnInvited denied <name> (<code>)` form. No text contains the token, the resource, or Biscuit's `detail`.

`audit.ts`: `AuditEvent` gains `authority?: { verdict: Verdict; reason: ReasonCode; blocks?: number }`. Tokens, keys, and arguments are never written (the existing `argsDigest` rule stays).

`serve.ts`: parses `[--config <path>] [--key-dir <path>]` (default `defaultKeyDir()`), calls `setupAuthority(config, { env: process.env, keyDir })` after `loadConfig` and before `gateway.connect(StdioServerTransport)`, and passes `check` to `createGateway`.

### Session binding

The gateway, never the request, supplies `session(...)`. Stdio has one agent per process, so the gateway has one session ID (see `setupAuthority`). A token created with `--session X` works only in a gateway started with `UNINVITED_SESSION=X`; a token with no session works in any. For stdio this only stops a bound token from working in a gateway configured with another ID. A later HTTP or multi-agent spec will mint one ID per authenticated connection, and `uninvited_narrow` will call `narrow(token, { session: <child connection id>, delegatedTo: <label> })`, so a token handed to agent B is dead in agent A's connection (red-team S2, invariant 3).

### CLI (`cli.ts`)

All commands accept `--key-dir <path>` (default `defaultKeyDir()`). Exit codes: `0` success or ALLOW, `1` DENY (`check` only; for `approve`, `diff`, `status` unchanged), `2` bad arguments or invalid input or unparsable token, `3` key store, Biscuit load, or missing root key (these commands never start upstreams, so the existing meaning of 3 does not apply).

| Command | Behavior |
|---|---|
| `invite --tools a__x,b__y --prefix /case/42/ [--prefix ...] --expires 1h [--session ID] [--fingerprint a__x=sha256:...]` | Loads or creates the root key, prints the token and a newline on stdout, nothing else. `--expires` is `^[1-9][0-9]*[smhd]$` and required. |
| `narrow <token> [--tools ...] [--prefix ...] [--expires 30m] [--session ID] [--fingerprint ...] [--delegated-to LABEL]` | Needs an existing `root.pub`; prints the narrowed token. At least one restriction flag. |
| `check <token> <tool> <path> [--session ID] [--fingerprint sha256:...]` | Prints `ALLOW` or `DENY <reason>` (`reason` from `AuthorizeResult`) plus ` blocks=<n>`; exit 0 or 1. `<tool>` is `alias__tool`. |

The token is a positional argument, so it is visible in the process list and shell history: acceptable for a local demo, noted in the README. The CLI never prints a private key. Stdout of `invite` and `narrow` is the token only, because the loader keeps Biscuit's start-up line off stdout.

## Data Models

The types above. Reason codes per layer: `ResourceReason` (normalization); `ok | logic | error | resource_invalid | request_invalid` (authority); the eight gateway codes in `decision.ts`.

## Error Handling

- `authorize` never throws; every failure is a DENY with a reason. Biscuit load failure with authority required denies every call `authority_unavailable`; the CLI exits 3.
- A corrupt or loose-permission key throws `KeyStoreError`; nothing is signed or verified with it. Invalid spec values throw `InvitationError`; the CLI prints the code and exits 2.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: P1 Narrowing never widens

For any root invitation, any chain of narrowings over tools, prefixes, expiry, and fingerprints, and any request, if the narrowed invitation allows the request then every ancestor in the chain allows it.

**Validates: Requirements 4.4, 4.6**

### Property 2: NORM An accepted path stays inside its prefix

For any prefix and any generated path, including hostile segments, if the normalizer accepts the path and the path starts with the prefix, then the path resolves inside the prefix directory; and an invitation on that prefix allows the path exactly when it is accepted and starts with the prefix.

**Validates: Requirements 1.1, 1.8, 1.9, 3.5, 5.8**

### Property 3: Session binding

For any two distinct session IDs A and B and any request the other checks allow, an invitation bound to A is allowed in session A and denied in session B or with no session.

**Validates: Requirements 6.1, 6.2, 6.5**

### Property 4: Serialization round trip

For any invitation built by `invite` and a chain of `narrow` calls, and any request, `parse(serialize(token))` gives the same verdict and reason as `token`.

**Validates: Requirements 3.6, 3.7, 3.10**

### Property 5: P3 The gateway forwards only when both checks pass

For any sequence of list, call, tool-change, approve, and token-change events with authority required, the gateway forwards a `tools/call` if and only if the tool's pin is approved and unchanged and the current token allows the tool.

**Validates: Requirements 8.2, 8.11**

## Testing Strategy

Property tests live in `*.property.test.ts`, start titles with an ID or `Property n:`, carry the `// Feature: authority, Property n: <title>` comment, never pass `numRuns`, and use the shared setup (`setupFiles` in the new package's `vitest.config.ts`).

- **NORM** (`normalize.property.test.ts`): prefixes from Safe_Segment lists joined with `/` and a trailing `/`; paths from a hostile segment generator (`..`, `.`, `%2e%2e`, `%2F`, `%252F`, `\`, empty, NUL, `a b`, unicode, plain segments, `prefix` segments themselves). Assertions: if `normalizeResource` accepts and `startsWith(prefix)`, then `path.posix.normalize(p).startsWith(prefix)`, `decodeURIComponent` once and twice (guarded) also stays inside, and no segment is `.` or `..`. End to end with Biscuit: for a token on that prefix, `authorize` allows exactly when the path is accepted and starts with the prefix.
- **P1** (`narrowing.property.test.ts`): a generated root, a chain of 1 to 4 `NarrowSpec`s drawn from the same small universe (tools, prefixes, fingerprints, sessions, expiries) and a request from that universe; every prefix of the chain is built with `narrow`, and the property is: child allows implies every ancestor allows. A second assertion: `narrow` with a spec that names a tool or prefix outside the parent never changes a parent DENY into ALLOW.
- Example tests: one per authority deny reason (including forged block, wrong root key, `limitMicros: 1`, tampered token), hostile values with `"`, `)`, `;` and newlines, `ed25519/x` rejected before the authorizer.
- Key store in a temp directory: create, reload, `perms` (POSIX only), ACL listing (Windows only), `corrupt`, `missing`.
- Gateway: one example per gateway reason code, in-memory upstream tests for both checks, no token, `off`, and the audit field; stdout tests; CLI tests with a temp key directory; **P3** extended (below).
- **P3 choice.** `authority: required` is the default, so P3 keeps its meaning by running with real tokens, not by turning authority off: the model gains a `SetToken` command (a broad token, or a token narrowed to exclude `t1`) on a mutable `getToken` holder, and a call is forwarded exactly when the pin is approved and unchanged **and** the model's token allows the tool. All other gateway tests set `"authority": "off"` in their config text and say so.

## Security Considerations

- Invariant 1: unmapped tools, missing tokens, and a missing check deny. Invariant 2: normalization rejects instead of rewriting. Invariant 3: the session comes from the gateway only. Invariants 5, 6: no token or key in logs, errors, or audit; owner-only key files; the gateway holds only the public key. Invariant 10: parameters of a constant code text.
- Known gaps: a token in `UNINVITED_TOKEN` is readable by anyone who can read `.kiro/settings/mcp.json` or the process environment; an agent with `shell` can read `~/.uninvited` (invariant 9); tokens have no revocation, only expiry; Windows ACLs are not re-verified on load; percent-encoded characters other than separators, dots, and `%` pass through for the upstream to interpret.

## Dependencies

| Package | Dependency | Version |
|---|---|---|
| authority | `@biscuit-auth/biscuit-wasm` | 0.6.0 (exact) |
| authority (dev) | `@types/node`, `fast-check`, `typescript`, `vitest` | `catalog:` |
| gateway | `@uninvited/authority` | `workspace:*` |

The authority package has no dependency on core or the gateway. Gateway tests reach it through a Vitest alias and tsconfig `paths` entry to `../authority/src/index.ts`, as for core; the gateway `build` script builds core and authority first.

## Decisions

1. **Option B, `packages/authority`** (see "Where Biscuit lives").
2. **No token means deny-all.** `authority` defaults to `"required"` and a missing token denies with `token_missing`, per invariant 1; identity-only is the explicit `"authority": "off"`. Demo: either set `UNINVITED_TOKEN` in the `mcp.json` `env` (token from `uninvited invite`), or set `"authority": "off"` to show pinning alone.
3. **Reject, never rewrite, paths**, so the checked string is the forwarded string. Prefixes must end in `/`.
4. **Expiry is required** on every invitation (at most 365 days) and uses integer epoch seconds.
5. **`root.pub` beside `root.key`**, so the gateway never loads the private key.
6. **Resource mapping is per tool and names one string argument**; no mapping, no call. A tool without a path argument cannot be authorized yet.
7. **Fingerprint binding is optional** and works as an exact allow-list of (tool, fingerprint) pairs.
8. **Sessions on stdio:** one ID per process, from `UNINVITED_SESSION` or random. Token in a positional CLI argument (no stdin mode).
9. **Windows:** `icacls` at creation, no re-verification on load.
10. **Required authority with no check wired denies everything** (`authority_unavailable`).
