# Design Document: kiro-task-invitations

## Overview

When Kiro starts a spec task, a `PreTaskExec` hook mints an Invitation (Biscuit token) for the tool `kiro__write`, narrowed to the paths the task text names. The existing write guard reads that token, so the agent can write only inside the task's paths. A `PostTaskExec` hook revokes the token; the next `PreTaskExec` revokes a leftover one. `uninvited task-scope <tasks.md> <taskId>` prints the derived scope without minting.

The guard covers Kiro's `write` tool only. Shell is not guarded (security invariant 9): a shell command can write any file the guard would block. Nothing here claims otherwise.

### Assumptions

- One spec task runs at a time. A second start revokes the first task's token.
- Hook and guard run in the repo root, which is also the workspace root (`event.cwd`).
- The root key already exists in `~/.uninvited/` (created by any `invite`); `task-start` creates it like `invite` does.
- Scope prefixes name directories. A named file widens to its parent directory, because the authority matches prefixes that end in `/`. A file in the workspace root has no usable parent and is rejected.
- The root `uninvited.config.json` supplies the revocation and usage directories.

## Verified and unverified Kiro facts

Sources: [Hook triggers](https://kiro.dev/docs/hooks/types/), [Hook actions](https://kiro.dev/docs/hooks/actions/), [Hooks overview](https://kiro.dev/docs/hooks/), [IDE 1.0 hooks](https://kiro.dev/docs/ide/whats-new-v1/hooks/).

| Fact | Status |
|---|---|
| Triggers `PreTaskExec` (before a spec task starts) and `PostTaskExec` (after it finishes); IDE and CLI V3. | Verified |
| Command hooks get JSON on stdin and run in the project root; `PreTaskExec` can block, `PostTaskExec` cannot. | Verified |
| Exit 0 adds stdout to the agent's context. Exit 2 blocks the event (`PreToolUse`, `UserPromptSubmit`, `PreTaskExec`); other non-zero codes are an error, and stderr goes to the agent. | Verified |
| `PreToolUse` matcher `write` covers all built-in file write tools. | Verified |
| `PreTaskExec` and `PostTaskExec` stdin fields (task id, task text, file list). The docs show the common fields (`hook_event_name`, `cwd`, `session_id`) for other triggers and none for task triggers. | Unverified |
| Whether Kiro marks the task `[-]` in `tasks.md` before `PreTaskExec` runs. | Unverified |
| Whether `PostTaskExec` fires when a task fails or is stopped. | Unverified |
| Whether Kiro's own edits to `tasks.md` and spec files pass through the `write` tool. | Unverified |

Because the task fields are unverified, the hook never relies on them alone (see Task_Locator).

## Architecture

```mermaid
graph TD
    K[Kiro] -->|PreTaskExec| S[task-start.mjs]
    K -->|PostTaskExec| E[task-end.mjs]
    K -->|PreToolUse write| G[guard-write.mjs]
    S --> L[task-hook-lib.mjs locateTask]
    S -->|spawn| C[uninvited task-start]
    E -->|spawn| D[uninvited task-end]
    C --> T[task-scope.ts deriveTaskScope]
    C --> A[Authority invite and narrow]
    C --> F[(.uninvited/task-token and task-state.json)]
    D --> R[(revoked.txt)]
    G --> F
    G -->|spawn| K2[uninvited check --spend --config]
    K2 --> R
```

## Components and Interfaces

### `packages/gateway/src/task-scope.ts` (pure, no I/O)

```ts
export type RejectReason =
  | 'not_relative' | 'invalid_path' | 'protected' | 'covers_protected' | 'root_file' | 'not_a_path';
export interface TaskScope {
  prefixes: string[];                        // sorted, minimal, each "/a/b/", at most 32
  source: 'task' | 'packages' | 'none';
  rejected: Array<{ text: string; reason: RejectReason }>;
  truncated: boolean;
}
export const BASELINE_PREFIXES = ['/docs/kiro-journal/'] as const;
export const PROTECTED_PREFIXES = ['/.kiro/settings/', '/.git/', '/.uninvited/'] as const;
export function extractTaskBlock(tasksText: string, taskId: string): string | undefined;
export function deriveTaskScope(tasksText: string, taskId: string): TaskScope;
```

Algorithm:

```pascal
ALGORITHM deriveTaskScope(text, id)
  block ← extractTaskBlock(text, id)          // checkbox line "- [ ] <id>" to the next checkbox line at the same or lower indent
  IF block = undefined THEN RETURN { prefixes: [], source: 'none', ... }
  cands ← backtickTokens(block) ∪ itemsOfFilesLines(block)    // `_Files:_` lines also accept comma-separated bare items
  scope ← resolve(cands)
  IF scope.prefixes is empty THEN
    cands ← backtickTokens(specLevelPackagesLines(text))      // `_Packages:_` lines outside any task block
    scope ← resolve(cands) with source 'packages'
  RETURN scope + BASELINE_PREFIXES when scope.prefixes is non-empty
```

`resolve` takes each candidate, in order: skip text with a space, `*` other than a trailing `/**` or `/*`, `://`, or a leading `@` or `-` (`not_a_path`). Convert `\` to `/`; strip a leading `./`; reject a drive letter or leading `/` (`not_relative`); reject a `..` or `.` segment, `%`, `:`, a control character, an empty segment, or more than 1024 characters (`invalid_path`). The last segment is a file when it matches `\.[A-Za-z0-9]{1,8}$` and the text has no trailing `/`; a file becomes its parent directory (`root_file` when the parent is the root). Every other entry is a directory. The prefix is `/` + path + `/`. A prefix that equals, lies under, or contains (is an ancestor of) a `PROTECTED_PREFIXES` entry is rejected (`protected`, `covers_protected`), compared in lowercase. The root prefix `/` is never derived. Finally the set is sorted, prefixes covered by a shorter prefix are dropped, and only the first 32 stay (`truncated: true`). The function reads no clock, environment, or file, so equal text gives equal output.

Baseline: the `kiro-journal` hook asks the agent to write `docs/kiro-journal/<file>.md`, so that directory is always in a non-empty scope. If the scope is empty the baseline is not added, so an empty scope stays empty.

### `packages/gateway/src/task-token.ts` (CLI, wired in `cli.ts`)

```ts
// uninvited task-scope <tasks.md> <taskId> [--json]
// uninvited task-start <tasks.md> <taskId> [--workspace-wide] [--expires 30m] [--max-calls 100]
//                      [--dir <path>] [--config <path>] [--key-dir <path>]
// uninvited task-end [--dir <path>] [--config <path>] [--key-dir <path>]
export async function runTask(argv: readonly string[], io: CliIo, deps: CliDeps): Promise<0 | 1 | 2 | 3>;
```

Exit codes: `task-scope` 0 non-empty scope, 1 empty scope, 2 bad input (unreadable file, unknown task id, bad option). `task-start` 0 minted, 1 empty scope (state written, no token), 2 bad input, 3 key store, Biscuit, or file error. `task-end` 0 always when it can finish (including "no active task"), 3 on a store or file error. Messages never contain token or key text.

`task-start` steps:

```pascal
PROCEDURE taskStart(tasksPath, id, opts)
  scope ← deriveTaskScope(read(tasksPath), id)                  // exit 2 if the file or task id is missing
  taskEnd(opts)                                                  // revokes a leftover active token
  IF opts.workspaceWide THEN prefixes ← ['/'] ELSE prefixes ← scope.prefixes
  IF prefixes is empty THEN writeState('empty', id, scope.rejected) ; print message ; RETURN 1
  token ← buildInvitation(authority, rootKey,
            { tools: ['kiro__write'], resourcePrefixes: prefixes, expiresAt },
            { maxCalls })                                        // maxCalls in a first narrowing block
  writeOwnerOnly(dir/task-token, serialize(token) + LF)          // failure: delete the file, exit 3
  writeState('active', id, prefixes, expiresAt)
  print scope summary (no token)
```

Bounds: `--expires` default `30m`, at most `4h`; `--max-calls` default `100`, at most `1000`. Larger values exit 2. `--workspace-wide` is the documented override: prefix `/`, still bounded by expiry, budget, and the guard's protected paths.

`task-end` reads `dir/task-token`, revokes its last block id through the same code as `revoke`, deletes the file, and writes state `ended`. A missing token file is not an error.

### `check --spend` (in `cli.ts`)

After an ALLOW, `--spend` charges the call budget with the gateway's `spend` logic (usage directory from the config, default `.uninvited/usage`). `DENY budget blocks=<n>` and exit 1 when exhausted; exit 3 on a store error. Without `--spend`, `check` is unchanged. `spend` moves to an export in `authority-check.ts` so the gateway and the CLI share it.

## Data Models

### `TaskScope` (returned by `deriveTaskScope`, see `task-scope.ts` above)

```ts
export interface TaskScope {
  prefixes: string[];     // sorted, minimal, each "/a/b/", at most 32
  source: 'task' | 'packages' | 'none';
  rejected: Array<{ text: string; reason: RejectReason }>;
  truncated: boolean;
}
```

**Validation rules**: every `prefixes` entry passes `normalizePrefix`, differs from `/`, and is neither equal to, under, nor an ancestor of a `PROTECTED_PREFIXES` entry (checked case-insensitively). `rejected` entries are informational only and never feed back into `prefixes`.

### `TaskState` (file `.uninvited/task-state.json`, see Files section below)

```ts
export interface TaskState {
  version: 1;
  status: 'active' | 'empty' | 'unlocated' | 'error' | 'ended';
  spec?: string;
  taskId?: string;
  prefixes?: string[];
  expiresAt?: string;      // ISO 8601
  message?: string;        // short, fixed text, never a path fragment with user data or a token
}
```

**Validation rules**: never holds token or key text. `prefixes` and `expiresAt` are present only when `status` is `active`. Any JSON parse failure or schema mismatch is treated by the guard as `status: 'error'`.

### Files in `.uninvited/` (git-ignored; the existing `.gitignore` has `.uninvited/`)

- `task-token`: one line, the serialized token. Owner-only: `0600` on POSIX, an ACL for the current user on Windows (same logic as the key store). If restriction fails, the file is removed and `task-start` exits 3.
- `task-state.json`: the `TaskState` shape defined above in Data Models. No token text.

### `scripts/hooks/task-hook-lib.mjs` (Node built-ins only, `.d.mts` beside it)

```ts
export function locateTask(event: unknown, env: Record<string, string | undefined>,
  readSpecs: () => Array<{ tasksPath: string; text: string }>): { tasksPath: string; taskId: string } | undefined;
```

Task_Locator order: (1) `event.task_id`, `taskId`, with `tasks_file`, `tasksFile`, or `spec` and `tasks_path` (all unverified names); (2) env `UNINVITED_TASK` as `<tasks.md path>#<taskId>`; (3) the single leaf task marked `- [-]` across `.kiro/specs/*/tasks.md`. More than one candidate, or none, returns `undefined`. Paths from the event must resolve under `.kiro/specs/` of the workspace, or they are ignored.

### Launchers and hook files

- `scripts/hooks/task-start.mjs`: reads stdin (5 s limit, no stdin to children), calls `locateTask`. On a hit it runs `process.execPath bin task-start <tasks.md> <id> --dir <cwd>/.uninvited --config <root>/uninvited.config.json` with `shell: false`, `stdio: ['ignore','pipe','pipe']`. On no hit it runs `task-end` and then writes state `unlocated` (through `task-start --unlocated`, an internal flag that writes state only). It always exits 0 and prints the scope summary or the failure reason on stdout, which Kiro adds to the agent's context. It never prints a token.
- `scripts/hooks/task-end.mjs`: runs `task-end`, exits 0.
- `.kiro/hooks/uninvited-task-start.json` (`PreTaskExec`) and `uninvited-task-end.json` (`PostTaskExec`): `node scripts/hooks/task-start.mjs` and `task-end.mjs`, `enabled: false`.

`PreTaskExec` exits 0 even when the scope is empty or minting failed: blocking the task start would stop read-only work, and the guard already blocks every write in those states.

### Guard changes (`guard-write-lib.mjs`, `guard-write.mjs`)

```ts
export const PROTECTED = ['/.kiro/settings/', '/.git/', '/.uninvited/'];   // same list as task-scope.ts
export function isProtected(resource: string): boolean;                    // lowercase prefix test, plus the exact dir name
export function decide(event, token, runCheck, platform?, state?): { allow: boolean; reason?: string };
```

Order in `decide`: path, cwd, `toResource`, **protected** (`protected_path`), **state** (`empty`, `unlocated`, `error`, or unreadable state block with `task_scope_empty`), token (`no_token`), `runCheck`. The launcher picks the token: `task-token` when state is `active`, else `UNINVITED_WRITE_TOKEN`, else `.uninvited/write-token`. It runs `check <token> kiro__write <resource> --config <root>/uninvited.config.json --spend`, so revocation and budgets apply. Block messages stay on stderr with exit 2 and end with "This hook guards the write tool only, not shell." For `task_scope_empty` and `denied` under a task token, the message adds: name the path in the task text (an item under `_Files:_` or in backticks) and restart the task, or run `node packages/gateway/bin/uninvited.mjs task-start <tasks.md> <id> --workspace-wide`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Prework is recorded below the properties.

### Property 1: Derived scope stays inside the workspace and outside protected directories

For any task text (including hostile segments from `testing.md`, backslashes, drive letters, `..`, encoded separators, and protected names in any letter case), every prefix from `deriveTaskScope` passes `normalizePrefix`, differs from `/`, is neither equal to, under, nor an ancestor of `/.kiro/settings/`, `/.git/`, or `/.uninvited/`, and the list holds at most 32 entries.

**Validates: Requirements 1.4, 1.5, 2.1, 2.2, 2.3**

### Property 2: Every allowed write lies under a derived prefix

For any task text, any token minted from its derived scope, and any raw write path, when `decide` allows the write, the resource lies under a derived prefix and is not protected.

**Validates: Requirements 7.1, 7.2, 2.2**

### Property 3: A revoked task token is denied

For any two tasks A and B and any resource inside A's scope, after `task-end` for A the check for A's token is DENY, a token minted for B is unaffected, and a token minted for A before `task-end` of an earlier task is denied only when that earlier revoke named it.

**Validates: Requirements 5.1, 5.2, 4.7**

### Property 4: Guard decision equals authority decision

For any task token (with any narrowing chain, revocation state, and budget) and any non-protected write path, `decide` allows exactly when `toResource` is ok and the authority decision (revocation, `authorize`, budget) for `kiro__write` and that resource is ALLOW; for protected paths `decide` always blocks.

**Validates: Requirements 7.1, 7.3, 7.4**

### Property 5: Scope derivation is deterministic

For any task text and task id, two calls to `deriveTaskScope` return deeply equal results, and the result does not depend on the text of other tasks that name no path.

**Validates: Requirements 1.8**

### Prework

- 1.x derivation, 2.x bounds, 7.x guard, 5.1 revoke, 1.8 determinism: PROPERTY (pure or in-process, input varies).
- 3.x scope command output, 4.x file permissions and exit codes, 6.x locator order, hook JSON fields: EXAMPLE tests.
- 6.5, 8.x: manual checklist (IDE behavior).

## Error Handling

| Condition | Result |
|---|---|
| Task id absent from `tasks.md` | `task-scope` and `task-start` exit 2; hook writes state `error` |
| Scope empty | `task-start` exit 1, state `empty`, no token; guard blocks writes with the widen message |
| Locator finds no task | state `unlocated`; guard blocks writes |
| Key store or Biscuit failure, owner-only restriction failure | exit 3, state `error`, no token file |
| `task-state.json` unreadable | guard blocks (`task_scope_empty`) |
| Revocation file or usage store unreadable | `check` exits 3 or DENY; guard blocks |
| `PostTaskExec` never fires | token expires on its own; the next `task-start` revokes it |

## Testing Strategy

Vitest 5 and fast-check 4, per `testing.md` (no `numRuns`, `Property <n>` titles, the `// Feature: kiro-task-invitations, Property <n>: <title>` comment). Tests use temp directories and `deps.keyDir`, `deps.authority`, `deps.now`, `deps.cwd`; none touch `~/.uninvited`. Properties 1 and 5 call `deriveTaskScope` directly; 2 and 4 use `decide` with an in-process authority as `runCheck`; 3 runs `runCli` for `task-start` and `task-end` against a temp config. Example tests cover the CLI output, state file, file mode on POSIX, launcher source scan (only `node:` imports, `shell: false`, `'ignore'`), hook JSON fields, and the shared protected-list equality between `task-scope.ts` and `guard-write-lib.mjs`. IDE behavior is covered by the manual checklist in `docs/kiro-demo.md`.

## Security Considerations

Default deny: an empty or unreadable scope blocks. No token in stdout, stderr, state, journal, or test output (invariant 5). `.uninvited/` stays git-ignored. Protected paths are blocked even for a workspace-wide token. Residual limits, stated in the README: shell is unguarded; the token is visible in argv to the local owner while `check` runs; a task text written by an agent can name wider paths, so the scope is reviewed with `task-scope` before the task runs; only one task at a time; a file named in a task widens to its directory.

## Dependencies

No new dependencies. Uses `@uninvited/authority`, the existing CLI helpers (`buildInvitation`, `parseExpires`, `parseMaxCalls`, revocation store), and Node built-ins in `scripts/hooks/`.
