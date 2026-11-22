# Design Document: kiro-integration

## Overview

Roadmap Task 12 connects UnInvited to Kiro in three ways: a `PreToolUse` hook that checks Kiro's `write` tool against an invitation, a Kiro Power (`power/`) that packages the gateway MCP entry and a setup skill, and `uninvited init`, which writes a starter config and prints the `mcp.json` entry. A demo flow and a manual checklist cover the part of Kiro that tests cannot reach.

The hook decides with the same code as the gateway: it converts the written path into a resource and runs `uninvited check`, which calls `normalizeResource` and the Biscuit authority. The hook guards `write` only. Shell commands can write any file the hook would block (security invariant 9), so nothing here claims to protect `shell`.

Assumptions (no questions were asked):
- The project is a TypeScript pnpm workspace (see `tech.md`). `uninvited` is a private package, so "npx uninvited init" means `pnpm exec uninvited init` or `node packages/gateway/bin/uninvited.mjs init` in this repo. Publishing to npm is out of scope.
- The write hook is for one workspace. It uses a separate write invitation: tool `kiro__write`, prefixes such as `/src/`. Alias `kiro` is a label, not a configured server.
- The hook file ships with `"enabled": false`, because default deny would block every agent write until a write invitation exists.

## Verified Kiro facts

Checked against official pages while writing this spec. Page dates are the "Page updated" dates shown.

| Fact | Source |
|---|---|
| Hook file `.kiro/hooks/<id>.json`: `version: "v1"`, `hooks[]` with `name`, `description`, `trigger` (PascalCase), `matcher`, `action {type, command}`, `timeout` (seconds, default 60), `enabled`. Command runs in the project root. | [Hooks](https://kiro.dev/docs/hooks/) (2026-11-12) |
| `PreToolUse` matcher is a tool ID, a category (`read`, `write`, `shell`, `web`, `spec`), a source selector (`@mcp`, `@<server>`), or a regex over tool IDs. A plain name is a regex, so `write` can also match other IDs containing that text. | [Hook types](https://kiro.dev/docs/hooks/types/) |
| MCP tool IDs in hook events look like `mcp_<server>_<tool>`. | [Hook types](https://kiro.dev/docs/hooks/types/) |
| Event JSON arrives on stdin: `hook_event_name`, `cwd`, `session_id`, `tool_name`, `tool_input`. In Kiro IDE 1.x stdin is written and closed, so a read ends. | [Hook types](https://kiro.dev/docs/hooks/types/); [AI-DLC payload capture](https://awslabs.github.io/aidlc-workflows/reference/kiro-ide-hook-payload/) |
| Exit 0 adds stdout to context. Any other exit code sends stderr to the agent, and for `PreToolUse` the tool call is blocked. Exit 2 is the documented "block" code in the hook tool contract; this design uses 2 for every block. | [Hook actions](https://kiro.dev/docs/hooks/actions/) |
| A Power is a folder with `plugin.json` (`$schema`, `name` kebab-case, `version`, `description`, `author.name`, `keywords`), optional `mcp.json` (`$schema`, `mcpServers`, `${VAR}` in `env`) and `skills/<name>/SKILL.md` (frontmatter `name`, `description`). Kiro prefixes installed server names (`power-<power>-<server>`). Import: Powers panel, Add Custom Power. | [Create powers](https://kiro.dev/docs/powers/create/) (2026-10-08) |

Not verified (listed in the manual checklist): the exact `tool_name` and path field of the IDE `write` tools (the hook accepts `path`, `file_path`, `filePath` and blocks if none is a string); whether `${VAR}` expands inside `mcp.json` `args`; whether a hook JSON can ship inside a Power (the docs list no such field, so it does not).

## Architecture

```mermaid
graph TD
    K[Kiro write tool] -->|PreToolUse JSON on stdin| H[scripts/hooks/guard-write.mjs]
    H --> L[guard-write-lib.mjs: toResource, decide]
    H -->|spawn node, no shell, stdin ignored| C[uninvited check token kiro__write resource]
    C --> A[authority: normalizeResource + Biscuit authorize]
    H -->|exit 0 allow, exit 2 block + stderr| K
    I[uninvited init] --> F[uninvited.config.json]
    I -->|stdout| M[mcp.json entry, pasted by the user]
    P[power/] --> U[plugin.json, mcp.json, skills/uninvited-setup]
```

## Components and Interfaces

### guard-write-lib.mjs (`scripts/hooks/`, Node built-ins only, plus `.d.mts`)

```ts
type Platform = 'win32' | 'posix';
interface HookEvent { tool_name?: unknown; tool_input?: unknown; cwd?: unknown }
type Decision = { allow: true } | { allow: false; reason: string };
interface CheckOutcome { code: number; stdout: string }

function toResource(rawPath: string, cwd: string, platform: Platform): { ok: true; resource: string } | { ok: false; reason: 'outside_workspace' };
function extractPath(input: unknown): string | undefined;          // path | file_path | filePath
function decide(event: HookEvent, token: string | undefined, runCheck: (resource: string) => CheckOutcome): Decision;
```

- `toResource`: on `win32`, `\` becomes `/` and drive letters and the `cwd` prefix compare case-insensitively. An absolute path must start with `cwd + '/'`; the remainder is the resource (leading `/` kept). A relative path becomes `'/' + path`. It never resolves `..` or `.`, so traversal reaches `normalizeResource` unchanged. A path outside the workspace is `outside_workspace`.
- `decide`: allow only if the event has a string path, `toResource` is ok, a token exists, and `runCheck` returns `code 0` with stdout starting `ALLOW`. Everything else blocks with a short reason. The reason never contains the token.

### guard-write.mjs (launcher)

1. Read stdin to the end (5 s limit, then block). Parse JSON. Bad JSON blocks.
2. `tool_name` starting with `mcp_` exits 0 without a check (the gateway guards MCP tools). Any other tool that reaches the hook is treated as a write.
3. Token: `UNINVITED_WRITE_TOKEN`, else the file `<cwd>/.uninvited/write-token` (at most 16 KiB, trimmed).
4. `runCheck` = `spawnSync(process.execPath, [bin, 'check', token, 'kiro__write', resource], { stdio: ['ignore','pipe','pipe'], shell: false, windowsHide: true, timeout: 8000 })`, where `bin` comes from `fileURLToPath(new URL('../../packages/gateway/bin/uninvited.mjs', import.meta.url))`. A spawn error, signal, or missing build (exit 2) blocks.
5. Allow: exit 0. Block: print `UnInvited blocked write: <reason>. This hook guards the write tool only, not shell.` to stderr and exit 2. Any uncaught error also exits 2.

The token is an argv value, visible in the process list for a moment. This matches the existing `check` command and the README's local-demo note.

### Hook file `.kiro/hooks/uninvited-write-guard.json`

```json
{ "version": "v1", "hooks": [{ "name": "uninvited-write-guard",
  "description": "Block the write tool unless a write invitation covers the path. Does not guard shell.",
  "trigger": "PreToolUse", "matcher": "write",
  "action": { "type": "command", "command": "node scripts/hooks/guard-write.mjs" },
  "timeout": 15, "enabled": false }] }
```

### `uninvited init` (`packages/gateway/src/init.ts`, wired in `cli.ts`)

```ts
interface InitDeps { cwd: string; binPath: string }            // binPath: absolute path of bin/uninvited.mjs
function starterConfigText(): string;                          // the two demo servers, authority "required"
function mcpEntry(o: { binPath: string; configPath: string }): string; // JSON text, forward slashes
async function runInit(args: string[], io: CliIo, deps: InitDeps): Promise<0 | 2>;
```

- Usage: `uninvited init [--config <path>] [--force]`. Default config path `uninvited.config.json` under `cwd`.
- Writes with the exclusive flag `wx`. If the file exists and `--force` is absent: exit 2, file untouched, message names `--force`. With `--force` it overwrites.
- Prints the entry on stdout (JSON only). Human text goes to stderr: what was written, then "paste this into .kiro/settings/mcp.json by hand".
- The entry: `{ "mcpServers": { "uninvited": { "command": "node", "args": [<bin>, "serve", "--config", <abs config>], "env": { "UNINVITED_TOKEN": "<paste output of: uninvited invite ...>" } } } }`. The token value is a placeholder. `init` never loads or creates keys and never touches `.kiro/settings/`.
- Unknown option, missing value, or a duplicate flag: exit 2, one stderr line, nothing written.
- `runCli` dispatches `init` before the fingerprint fallback. `bin/uninvited.mjs` already forwards every non-`serve` command to `runCli`, so it needs no change. The `deps.binPath` default is `fileURLToPath(new URL('../bin/uninvited.mjs', import.meta.url))` (from `dist/`).

### Power (`power/`)

```text
power/plugin.json                       name "uninvited", version, description, author, keywords, license MIT
power/mcp.json                          server "uninvited": stdio, node, args [${UNINVITED_HOME}/packages/gateway/bin/uninvited.mjs, serve, --config, ${UNINVITED_CONFIG}], env UNINVITED_TOKEN ${UNINVITED_TOKEN}
power/skills/uninvited-setup/SKILL.md   steps: build, approve, invite, set env, restart MCP; says the write hook is separate and guards write only
```

## Data Models

Write invitation: `uninvited invite --tools kiro__write --prefix /src/ --expires 1h`, saved to `.uninvited/write-token` (the `.uninvited/` folder is already git-ignored; Task 1 of the tasks checks that). Resource for a write is `/` plus the workspace-relative POSIX path.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Hook decision equals authority decision

For any write invitation (an invite narrowed by any chain of `tools`, `prefix`, and `expires` restrictions), any workspace `cwd`, and any raw write path, `decide` allows exactly when `toResource` is ok and `authority.authorize` returns ALLOW for server `kiro`, tool `write`, and that resource.

**Validates: Requirements 1.2, 1.5, 1.6**

### Property 2: Rejected or out-of-prefix paths are always blocked

For any raw path built from hostile segments (`..`, `.`, empty, `%2F`, `%2f`, `%5C`, `%252F`, `%2e%2e`, `\`, NUL, dot-and-space) and any invitation prefix, `decide` blocks whenever `normalizeResource` rejects the resource or the resource does not start with the prefix. When it allows, the resource normalizes `ok` and starts with the prefix.

**Validates: Requirements 1.3, 1.4**

### Property 3: Paths outside the workspace never produce a resource

For any `cwd` and any absolute raw path that does not start with `cwd + '/'` (under the platform's comparison rule), `toResource` returns `outside_workspace`; for any path under `cwd`, the resource equals the remainder of the path.

**Validates: Requirements 1.1**

### Property 4: `init` never overwrites without `--force`

For any existing file content at the config path, `runInit` without `--force` exits 2 and leaves the bytes identical; with `--force` it replaces the content with the starter config.

**Validates: Requirements 6.2, 6.3**

### Property 5: Starter output is valid and secret-free

For any config path and bin path, `starterConfigText()` passes `parseConfig`, `mcpEntry` parses as JSON with exactly one server named `uninvited`, `args` ends with `--config <configPath>`, and neither output contains a private-key marker (`ed25519-private/`), a Biscuit token, or a path under `.kiro/settings`.

**Validates: Requirements 6.1, 6.4, 6.5, 6.6**

## Error Handling

| Condition | Result |
|---|---|
| Bad stdin JSON, no path field, no token, `check` not built, spawn error or timeout | exit 2, stderr reason, write blocked |
| `tool_name` starts with `mcp_` | exit 0, no check |
| `check` prints `DENY ...` (exit 1) or errors (exit 2 or 3) | exit 2, reason `denied` or `check_failed`; the stderr line has no token text |
| `init` target exists without `--force` | exit 2, nothing written |
| `init` cannot write the file | exit 2, one stderr line |

## Testing Strategy

- Property tests (fast-check, `fc.assert(fc.property(...))`, no `numRuns`) in `packages/gateway/test/write-guard.property.test.ts` (P1 to P3) and `init.property.test.ts` (P4, P5). They import `guard-write-lib.mjs` by relative path and use the in-process authority (`createAuthority`, temp key pair), so no build is needed in CI. Tag format from `testing.md`.
- Example tests: hook JSON fields and matcher (`write` does not match `shell`), launcher source scan (Node built-ins only, `shell: false`, `'ignore'` stdin, no `bash`), one real-bin run skipped when `dist/` is absent, power file checks, `init` output and exit codes, README and checklist contain the required commands.
- Manual: the checklist in `docs/kiro-demo.md`.

## Security Considerations

Default deny at every step (invariants 1, 2). Normalization is the authority's, not a copy. No token or key text in stderr or tests' output (invariant 5). The hook says it guards `write` only (invariant 9). `init` writes nothing under `.kiro/settings/`, creates no keys, and prints a placeholder token.

## Dependencies

No new dependencies. Uses existing `@uninvited/authority`, `zod` (through `parseConfig`), Vitest 5, fast-check 4.
