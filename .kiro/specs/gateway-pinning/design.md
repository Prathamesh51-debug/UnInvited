# Design Document: gateway-pinning

## Overview

This spec turns `@uninvited/gateway` into a working MCP gateway for check 1 ("Tool identity"). Agents connect over stdio. The gateway starts the configured upstream servers, proxies only tool traffic, and enforces `uninvited.lock`: a tool that is not approved, or differs from its approval, is hidden from `tools/list` and blocked at `tools/call` with the text "Not who you invited". It adds the `approve`, `diff`, and `status` CLI commands, a `SessionStart` hook that warns when a Kiro MCP server bypasses the gateway, and a README example for `.kiro/settings/mcp.json`.

Not in this spec: Biscuit and the authority check (a typed slot is left), tokens, sessions, HTTP listening, scripted scenarios, the dashboard, the LLM mode, the `PreToolUse` guard, the Kiro Power. Choices made without asking are in "Decisions". Code is TypeScript, as `tech.md` requires.

## Architecture

```mermaid
graph TD
    AGENT["Agent (Kiro)"] -->|"stdio MCP"| PROXY
    subgraph GW["@uninvited/gateway"]
        PROXY["proxy.ts"] --> DECIDE["decision.ts: identity check + authority slot"]
        DECIDE --> PINS["pins.ts (pure) + lockfile.ts (atomic I/O)"]
        PROXY --> AUDIT["audit.ts (JSONL)"]
        PROXY --> UP["upstream.ts: connector, identity at start"]
    end
    UP -->|"stdio (default) or InMemoryTransport (tests)"| SRV["Upstream MCP servers"]
    CORE["@uninvited/core"] --> GW
    CLI["uninvited approve / diff / status"] --> PINS
    CLI --> UP
```

Core stays pure; all new code is in `@uninvited/gateway` except the shared test setup. The gateway never writes `approved`: only the CLI does, so an agent cannot approve its own tools through MCP. The gateway writes only `pending` and `quarantined` transitions.

New files: `packages/test-setup/`, gateway `src/{config,lockfile,pins,decision,audit,names,upstream,proxy,serve}.ts`, `scripts/hooks/check-mcp-routing.mjs`, `.kiro/hooks/check-mcp-routing.json` (the only new hook file), and a demo `uninvited.config.json` (committed). The user creates `uninvited.lock` with `approve`.

## Components and Interfaces

### Config (`config.ts`)

`uninvited.config.json`, validated with zod 4.6.7 (`import * as z from 'zod/v4'`, new exact dependency of gateway), `.strict()`, at most 256 KiB. Paths are relative to the config file's directory.

```json
{ "version": 1, "lockfile": "uninvited.lock", "auditLog": ".uninvited/audit.jsonl",
  "servers": [
    { "alias": "crypt", "transport": "stdio", "command": "node",
      "args": ["packages/demo-servers/dist/crypt-files-stdio.js"],
      "env": { "CRYPT_FILES_DIR": "packages/demo-servers/servers/crypt-files" }, "cwd": ".",
      "identityDir": "packages/demo-servers/servers/crypt-files" },
    { "alias": "docs", "transport": "stdio", "command": "npx", "args": ["some-mcp@1.2.3"] } ] }
```

```ts
export interface StdioServerConfig { alias: string; transport: 'stdio'; command: string; args: string[]; env?: Record<string,string>; cwd?: string; identityDir?: string }
export interface HttpServerConfig  { alias: string; transport: 'http'; url: string }
export interface GatewayConfig { version: 1; lockfile: string; auditLog: string; servers: (StdioServerConfig | HttpServerConfig)[]; baseDir: string }
export class ConfigError extends Error {}
export function parseConfig(text: string, baseDir: string): GatewayConfig;     // throws ConfigError
export async function loadConfig(path: string): Promise<GatewayConfig>;
```

Rules: `alias` matches `^[a-z][a-z0-9]{0,15}$` (no underscore, so the first `__` in a prefixed name is the separator) and is unique; 1 to 20 servers; at most 64 `args`; a stdio server needs `identityDir` (identity kind `local`) or an `npx`/`npx.cmd` command (kind `npx`), else `ConfigError`. `env` values are passed to the child and never logged.

### Names (`names.ts`)

```ts
export function prefixName(alias: string, tool: string): string | undefined;           // `${alias}__${tool}`; undefined if over 128 chars
export function splitName(name: string): { alias: string; tool: string } | undefined;  // splits at the FIRST '__'; alias must match the alias regex
```

### Lockfile (`lockfile.ts`, `pins.ts`)

`uninvited.lock`: JSON, 2-space indent, keys sorted by code unit, trailing newline.

```json
{ "version": 1, "servers": { "crypt": {
    "identity": { "state": "approved", "id": "sha256:...", "approvedAt": "2026-11-20T10:00:00.000Z" },
    "tools": {
      "read_file": { "state": "quarantined", "fingerprint": "sha256:<approved>", "definition": { "name": "read_file", "inputSchema": {} }, "seen": "sha256:<current>" },
      "new_tool":  { "state": "pending", "seen": "sha256:..." } } } } }
```

```ts
export type PinState = 'pending' | 'approved' | 'quarantined';
export interface IdentityPin { state: PinState; id?: string; seen?: string; approvedAt?: string }
export interface ToolPin { state: PinState; fingerprint?: Fingerprint; definition?: ToolDefinition; seen?: Fingerprint; approvedAt?: string }
export interface LockFile { version: 1; servers: Record<string, { identity: IdentityPin; tools: Record<string, ToolPin> }> }
export class LockError extends Error {}
export function parseLock(text: string): LockFile;               // zod; throws LockError
export function serializeLock(lock: LockFile): string;           // stable text
export async function readLock(path: string): Promise<LockFile>; // missing file = empty lock; invalid = LockError
export async function writeLockAtomic(path: string, lock: LockFile): Promise<void>;
```

- `approved` and `quarantined` pins store the approved `fingerprint` and `definition` (the five fingerprinted fields), because a fingerprint alone cannot give a field diff. `parseLock` rejects an approved pin whose `fingerprint` is not `fingerprintTool(definition)`, so a hand edit cannot desynchronize them. `pending` has `seen` only; `quarantined` also has `seen`.
- `writeLockAtomic` writes `<lock>.<pid>.<random>.tmp` in the same directory, `fsync`s, and `rename`s over the target (3 retries, 50 ms apart, on `EPERM`/`EBUSY` for Windows readers); the temp file is removed on failure.
- The gateway re-reads the lock for every list and call, so `approve` in another terminal applies without a restart; concurrent writers use read-modify-write and the last atomic rename wins. A corrupt lock fails closed (`lock_invalid`: empty lists, denied calls, CLI exit 2) and is never overwritten. An upstream that cannot start or list contributes no tools and its calls are denied `upstream_unavailable`.

Pure pin logic (`pins.ts`):

```ts
export type ToolState = 'approved' | 'pending' | 'quarantined';
export interface ToolEvaluation { state: ToolState; reasons: ReasonCode[]; diff?: FieldChange[] }
export function evaluateIdentity(pin: IdentityPin | undefined, current: string | undefined): { state: PinState; reasons: ReasonCode[] };
export function evaluateTool(identityOk: boolean, pin: ToolPin | undefined, current: ToolDefinition): ToolEvaluation;
export function recordObservation(lock: LockFile, alias: string, identity: string | undefined, tools: readonly ToolDefinition[]): LockFile;
export function approveServer(lock: LockFile, alias: string, identity: string, tools: readonly ToolDefinition[], only: string | undefined, now: Date): LockFile;
```

`evaluateTool`, first match wins:
1. `identityOk` false: `quarantined` + `identity_mismatch` if the identity pin was approved, else `pending` + `identity_unpinned`.
2. No pin, or a `pending` pin: `pending`, `tool_pending`.
3. `quarantined` pin: stays `quarantined`, `tool_quarantined`, with `diff = diffTools(pin.definition, current)`. Quarantine is sticky: a tool that changes and changes back stays blocked until re-approved, which stops a server from showing the clean definition at review time and the poisoned one later.
4. `approved` pin and `fingerprintTool(current) === pin.fingerprint`: `approved`, `ok`.
5. `approved` pin, different fingerprint: `quarantined`, `tool_changed`, with `diff`.

`recordObservation` sets `seen` on pending tools, moves rule-5 tools and a changed approved identity to `quarantined`, never creates `approved`, never deletes. `approveServer` sets the identity and the chosen tools (all, or `only`) to `approved` with current fingerprint and definition, clears `seen`, and leaves other tools alone.

### Decision (`decision.ts`)

```ts
export type ReasonCode = 'ok' | 'identity_mismatch' | 'identity_unpinned' | 'identity_error' | 'tool_unknown' | 'tool_pending'
  | 'tool_quarantined' | 'tool_changed' | 'relist_required' | 'upstream_unavailable' | 'transport_unsupported' | 'lock_invalid' | 'method_denied';
export interface CallContext { alias: string; tool: string; args: unknown }   // args reach checks, never logs
export interface CheckResult { verdict: Verdict; reasons: ReasonCode[]; diff?: FieldChange[] }
export type Check = (ctx: CallContext) => CheckResult | Promise<CheckResult>;
/** Seam for the Biscuit authority check, added by a later spec. Not wired in this spec. */
export type AuthorityCheck = Check;
export async function decideCall(ctx: CallContext, identity: Check, authority?: AuthorityCheck): Promise<CheckResult>;
```

`decideCall` runs the identity check and, if given, the authority check, and returns `combineVerdicts` of their verdicts, all reasons, and the first `diff`. A check that throws counts as `DENY` with `identity_error`. A later spec makes `authority` required in production wiring.

### Audit (`audit.ts`)

```ts
export interface AuditEvent {
  v: 1; ts: string; kind: 'list' | 'call' | 'method' | 'identity' | 'refresh';
  alias?: string; tool?: string; verdict?: Verdict; reasons: ReasonCode[];
  fingerprint?: Fingerprint; argsDigest?: string;
  diff?: { field: string; before: string; after: string }[];   // canonical JSON cut to 200 chars
  listed?: number; hidden?: number;
}
export interface AuditSink { write(e: AuditEvent): Promise<void> }
export function createFileAuditSink(path: string): AuditSink;           // one JSON line per event via appendFile, creates the directory
export function createArgsDigester(): (args: unknown) => string;
```

One event per `tools/list`, per `tools/call` (ALLOW or DENY), per denied method, per identity result at start, and per `list_changed` refresh. Arguments, `env`, upstream error text, and results are never written. `argsDigest` is the first 16 hex characters of an HMAC-SHA256 over the canonical arguments, keyed with 32 random bytes made once per process and never stored: a plain hash would let a log reader guess a short secret argument, while a throwaway key allows comparing calls within one run only. Arguments that cannot be canonicalized get `unhashable`. A write failure goes to stderr and the call continues.

### Upstream (`upstream.ts`)

```ts
import type { Transport } from '@modelcontextprotocol/client';
export type UpstreamConnector = (server: StdioServerConfig | HttpServerConfig, baseDir: string) => Promise<Transport>;
export const defaultConnector: UpstreamConnector;     // stdio: StdioClientTransport; http: throws (transport_unsupported)
export type IdentityOutcome = { ok: true; id: string; caveats: readonly string[] } | { ok: false; reason: ReasonCode; detail: string };
export async function resolveIdentity(server: StdioServerConfig | HttpServerConfig, baseDir: string): Promise<IdentityOutcome>;
export async function listAllTools(client: Client): Promise<ToolDefinition[]>;   // follows nextCursor, at most 10 pages and 500 tools
```

`resolveIdentity`: `identityDir` set gives `serverIdentity({ kind: 'local', command, args, files: await hashServerFiles(dir) })`; an `npx` command gives `{ kind: 'npx', command, args }`; a `serverIdentity` failure gives `identity_error` with the `IdentityReason` as `detail`; `http` gives `identity_error` with detail `transport_unsupported`. The default connector builds `StdioClientTransport` (`command`, `args`, `env` merged over the default environment, `cwd` resolved against `baseDir`, `stderr: 'inherit'`); its import path `@modelcontextprotocol/client/stdio` comes from the docs, so task 1.2 verifies it. Tests inject a connector that returns one half of `InMemoryTransport.createLinkedPair()` with a server on the other half, so no test starts a process except the optional smoke test and the hook-script test.

### Gateway (`proxy.ts`, `serve.ts`)

```ts
export interface GatewayOptions { config: GatewayConfig; connector?: UpstreamConnector; authority?: AuthorityCheck; audit?: AuditSink; now?: () => Date }
export interface Gateway {
  start(): Promise<void>;                       // per server: resolve identity, record it, connect only if approved and equal
  connect(agentTransport: Transport): Promise<void>;
  close(): Promise<void>;
  idle(): Promise<void>;                        // resolves when no list_changed refresh is pending (for tests)
}
export function createGateway(opts: GatewayOptions): Gateway;
```

`serve.ts` (`node packages/gateway/bin/uninvited.mjs serve [--config <path>]`) loads the config, starts the gateway, connects `StdioServerTransport` (`@modelcontextprotocol/server/stdio`), and closes on SIGINT/SIGTERM. The agent-facing server is the SDK's low-level `Server`, with capabilities `{ tools: { listChanged: true } }` only and just two request handlers (`tools/list`, `tools/call`). Every other request therefore gets MethodNotFound; task 1.2 verifies this against the installed typings and decides how to write the `method` audit event (a fallback request handler if the SDK offers one).

**Start.** Resolve identity first, before launching anything (red-team S6). `approved` and equal: connect. Otherwise the upstream is not launched. Record the result with `recordObservation` and write an `identity` audit event. An unapproved or modified server's code never runs under the gateway.

**`tools/list`.** For each connected upstream, list tools, evaluate against a fresh lock, apply `recordObservation` if a pin moved, and return only `approved` tools renamed `<alias>__<tool>`. The `list` event counts listed and hidden tools.

**`tools/call`.**
1. `splitName` fails, alias unknown, or server not connected: `DENY` `tool_unknown` (default deny).
2. Server `dirty`: `DENY` `relist_required`.
3. Re-list the upstream and find the bare tool name; absent means `tool_unknown`. This catches a server that changes a definition without sending `list_changed`.
4. `decideCall(ctx, identityCheck, opts.authority)`, where `identityCheck` reads the lock and runs `evaluateTool`.
5. `DENY`: write the audit event (with `diff`) and return the error result. `ALLOW`: forward the bare name and arguments, write the `call` event, return the upstream result unchanged.

The re-list in step 3 and the forward in step 5 are separate requests, so a tool could change between them; this gap is accepted for a local gateway.

**Denied-call result.** `{ isError: true, content: [{ type: 'text', text }] }`, so the agent and user see it as tool output:
- changed or quarantined tool: `Not who you invited: crypt__read_file changed since you approved it (fields: description). Run: uninvited diff crypt read_file`
- identity: `Not who you invited: server "crypt" changed since you approved it. Run: uninvited diff crypt`
- other: `UnInvited denied crypt__read_file (<reason code>)`

The text names changed fields, never their values: a changed description is the injection payload and must not be echoed to the model. Values go to the audit log and `uninvited diff`.

**`list_changed` from an upstream** (red-team S6). The notification handler sets `dirty = true` at once, then refreshes: list, evaluate, `recordObservation`, write a `refresh` event, clear `dirty`, and send `notifications/tools/list_changed` to the agent. While `dirty`, every call to that alias is denied `relist_required`. If the refresh fails, `dirty` stays until a later list succeeds. This is the only notification the gateway sends; other upstream notifications are dropped.

### CLI (`cli.ts`, `bin/uninvited.mjs`)

```ts
export interface CliDeps { connector?: UpstreamConnector; cwd?: string; now?: () => Date }
export async function runCli(argv: readonly string[], io: CliIo, deps?: CliDeps): Promise<0 | 1 | 2 | 3>;
```

Commands: `fingerprint` (unchanged), `approve <alias> [tool]`, `diff <alias> [tool]`, `status`, each with `[--config <path>]` (default `uninvited.config.json` in the current directory), and `serve` (handled by `bin/uninvited.mjs`). The commands read the lock fresh and need current upstream tools, so they start the configured upstream once: resolve identity, connect (only when allowed, below), `listAllTools`, close.

| Command | Behavior | Exit |
|---|---|---|
| `approve <alias>` | Spawns the upstream (the user is explicitly approving it), lists tools, pins identity and all tools, prints `approved <alias>: identity sha256:... and N tools`, one line per tool, and a `~ field` line per change from an earlier approval. | 0 |
| `approve <alias> <tool>` | Needs the identity already approved and equal; pins that tool. | 0 |
| `diff <alias> [tool]` | Identity not approved and equal: prints `identity: <state>`, starts nothing. Otherwise lists tools and prints each non-approved tool as `<tool>: <state>` with `~ <field>: <before> -> <after>` lines (same format as `fingerprint`). | 0 none, 1 differences |
| `status` | One line per server and per tool: `<alias>[/<tool>] <state>`. Never starts a server that is not identity-approved. | 0 all approved, 1 otherwise |
| any | Unknown command, alias, or tool; bad config; corrupt lock; `approve <alias> <tool>` on an unapproved identity; identity cannot be computed. One stderr message, nothing on stdout. | 2 |
| any | Upstream cannot connect or list. The lock is not written. | 3 |

`approve` writes the lock once, at the end, with `writeLockAtomic`.

## Kiro integration

**Hook** `.kiro/hooks/check-mcp-routing.json`: `{ "version": "v1", "hooks": [{ "name": "check-mcp-routing", "trigger": "SessionStart", "action": { "type": "command", "command": "node scripts/hooks/check-mcp-routing.mjs" }, "timeout": 10, "enabled": true }] }` plus a `description`. Per the Kiro hook docs, stdout of a `SessionStart` command that exits 0 is added to the agent's context; other exits only show a stderr warning. The script therefore always exits 0 and prints only when it has a warning.

`scripts/hooks/check-mcp-routing.mjs` (Node built-ins only, no build needed) finds the repo root from `import.meta.url` and reads `.kiro/settings/mcp.json` (or the path in `argv[2]`, for tests).
- A server is routed when its `args` contain a path ending in `uninvited.mjs` followed by `serve`, or its `command` basename is `uninvited`, `uninvited.cmd`, or `uninvited-gateway`. Entries with `disabled: true` are skipped.
- Missing file: no output. Invalid JSON or no `mcpServers` object: `UnInvited warning: cannot read .kiro/settings/mcp.json (<reason>); MCP routing not checked.` Unrouted servers: `UnInvited warning: these MCP servers bypass the gateway and get no pinning: a, b. Route them through uninvited.config.json (see README).`
- Exit 0 on every path, including a caught exception.

**Example config.** The README gets a "Use with Kiro" section with the snippet below and the user steps: build, copy the snippet into `.kiro/settings/mcp.json` (Kiro blocks agents from writing that folder, so no task writes it), run `uninvited approve crypt` and `approve mail`, restart the session. If the relative path fails on a machine, use an absolute path.

```json
{ "mcpServers": { "uninvited": { "command": "node",
  "args": ["packages/gateway/bin/uninvited.mjs", "serve", "--config", "uninvited.config.json"] } } }
```

## Stdout hygiene and Biscuit loading (DR-3)

Stdout of `uninvited serve` carries only JSON-RPC. Gateway `src/` has no `console.log`, `console.info`, `console.debug`, or `process.stdout` (diagnostics use `console.error`) and no static import of `@biscuit-auth/biscuit-wasm`; `hygiene.test.ts` scans for them, with no exception because the transport comes from the SDK. `bin/uninvited.mjs` gives `runCli` `process.stdout.write` only for non-`serve` commands.

The authority spec must load Biscuit this way: no static import from any module reachable from `serve.ts`; one cached `loadBiscuit()` that saves `console.log`, points it at `console.error`, awaits `import('@biscuit-auth/biscuit-wasm')`, then restores it. DR-3 says the start function prints `biscuit-wasm loading` during import, possibly bypassing `console.log`, so that spec must also run a stdio smoke test that checks stdout starts with JSON-RPC, and move Biscuit to a separate process if it does not.

## Shared fast-check setup

The gateway is the third package needing the setup (P3 uses fast-check), so `testing.md` calls for extraction. The private package `packages/test-setup` (`@uninvited/test-setup`) holds `src/fast-check.ts` and `test/num-runs.test.ts`, both moved from core. Core, gateway, and spikes name the file in `setupFiles` by relative path (`../test-setup/src/fast-check.ts`, and `../packages/test-setup/src/fast-check.ts` for spikes), so no build or workspace dependency is needed. Both old copies are deleted and `testing.md` "Shared setup" is rewritten.

## Data Models

The data models are the TypeScript types above: `GatewayConfig`, `LockFile`, `IdentityPin`, `ToolPin`, `ToolEvaluation`, `ReasonCode`, `CheckResult`, `AuditEvent`. Config and lockfile are zod-validated at the trust boundary; fingerprints and ids match `^sha256:[0-9a-f]{64}$`; audit events have `v: 1` and never hold arguments, `env`, or results.

## Error Handling

- Invalid config or unknown alias: `ConfigError`; CLI exit 2; `serve` exits 1 before any upstream starts.
- Upstream identity not approved: not launched, tools hidden, calls denied. Audit write failure: stderr line, call continues.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: P3 The gateway forwards only approved, unchanged tools

For any sequence of list, call, tool-change, and approve events, the gateway forwards a `tools/call` to the upstream if and only if the tool's pin is approved and equals the upstream's current definition, and `tools/list` shows exactly those tools.

**Validates: Requirements 3.5, 6.1, 7.7**

### Property 2: Lockfile round trip and stable text

For any valid lockfile, `parseLock(serializeLock(lock))` equals `lock`, and serializing the parsed result returns the same text, whatever the key order used to build `lock`.

**Validates: Requirements 4.1, 4.2**

### Property 3: A tool is approved only when identity, pin, and fingerprint all match

For any tool definition, tool pin (or none), and identity state, `evaluateTool` returns `approved` if and only if the identity is approved and equal, the pin is `approved`, and `fingerprintTool(current)` equals the pin fingerprint; otherwise it returns `pending` or `quarantined`.

**Validates: Requirements 6.2**

### Property 4: Prefixed names split back

For any valid alias and tool name (including names containing `__`) whose prefixed name is at most 128 characters, `splitName(prefixName(alias, tool))` returns the same alias and tool.

**Validates: Requirements 2.5**

### Property 5: Audit events never hold argument values

For any tool arguments containing a unique marker string, the JSON line of the audit event for a call with those arguments does not contain the marker.

**Validates: Requirements 8.4**

## Testing Strategy

Property tests live in `*.property.test.ts`, start titles with `P3:` or `Property n:`, carry the `// Feature: gateway-pinning, Property n: <title>` comment, never pass `numRuns`, and use the shared setup.

- **P3** (`gateway.property.test.ts`, in-process): a gateway over a one-alias config and a fake upstream `McpServer` with tools `t1`, `t2`, `t3` whose handler increments a counter, joined by `InMemoryTransport.createLinkedPair()`, with a temp-dir lock. Commands for `fc.commands` and `fc.asyncModelRun`: `List`, `Call(tool)`, `Change(tool)` (`update({ description: <fresh text> })` on the upstream tool, then `await gateway.idle()`), `Approve(tool)` (`approveServer` on the lock with the upstream's current tools, as the CLI does). The model holds `current[tool]` and `approved[tool]` version numbers. After every command: a `Call` increments the counter if and only if `approved[tool] === current[tool]`; `List` shows exactly the approved-and-matching tools; a denied call is `isError` and leaves the counter alone. Each run builds a fresh gateway and temp dir and removes it.
- Pure property tests: Properties 2 to 5 below.
- Example tests, one per deny path: unknown tool, unknown alias, unknown methods (`resources/list`, `prompts/list`, `sampling/createMessage` through a raw `client.request`), pending, quarantined, changed with sticky quarantine, identity mismatch (code changeling in a temp copy, upstream not launched), `list_changed` then a blocked call (upstream re-list held on a deferred promise), corrupt lock. Also the "Not who you invited" text, the audit `diff`, hidden listing, prefixing, `tools` as the only capability, `initialize` and `ping`.
- Lockfile round trip and atomic write in a temp dir; CLI `approve`, `diff`, `status` with an injected connector and every exit code; the hook script run with `process.execPath` on sample `mcp.json` files. Optional: a stdio smoke test spawning `uninvited serve`.

## Security Considerations

- Invariants 1 and 4: unknown, pending, quarantined, and unreachable deny; only `tools/list`, `tools/call`, and `list_changed` are handled. Invariants 5 and 7: no env values, arguments, or results in logs.
- Invariant 9: nothing claims to protect `shell`; an agent with `shell` can edit `uninvited.lock` or the config. Signing the lock is later work.
- Known gaps: the call-time check-to-forward gap; server files outside `identityDir`; `npx` dependencies; `http` upstreams not connected.

## Dependencies

| Package | Dependency | Version |
|---|---|---|
| gateway | `@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `zod` | 2.4.0, 2.4.0, 4.6.7 (exact) |
| gateway (dev) | `fast-check` | `catalog:` |
| test-setup | `fast-check`, `typescript`, `vitest`, `@types/node` | `catalog:` |

Gateway tests import the demo servers through a Vitest alias and a tsconfig `paths` entry to `../demo-servers/src/index.ts`, not a package dependency, because demo-servers already depends on gateway and a reverse dependency would cycle.

## Decisions

1. **Extract the shared fast-check setup** (`packages/test-setup`): one small file, and it ends the duplicate-copy rule.
2. **Hide, do not mark, unapproved tools.** A marked tool still puts its description in the model's context, and a changed description is the attack. Hiding keeps the tool list equal to what the user approved. The user runs `status` to see what is hidden.
3. **Do not launch an upstream whose identity is not approved and equal**, so changed code never runs under the gateway. Only `approve` starts an unapproved server.
4. **Re-list before every call**, **sticky quarantine** until re-approval, and **the lock stores the approved definition** so `diff` can show fields.
5. **`approve` has no confirmation prompt**; it prints what it pins. The routing hook reads only the workspace `mcp.json`.
6. **`http` upstreams are in the config schema but not connected**: the HTTP client transport is unverified and HTTP is out of scope.
7. **Audit write failures do not block calls.** Denied calls are `isError` results, not JSON-RPC errors, so Kiro shows them as tool output. Config-relative paths keep behavior independent of the working directory.