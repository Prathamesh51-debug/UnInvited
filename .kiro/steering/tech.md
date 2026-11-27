---
inclusion: always
---
# UnInvited: tech

Stack, commands, and conventions for every package. Product terms are in `product.md`, security rules in `security-invariants.md`, and test conventions in `testing.md` (loaded for `*.test.ts` files).

## Stack

- TypeScript 7 (strict, ES2022, NodeNext), Node 24, pnpm 10.34.9 through Corepack, Vitest 5 with fast-check 4, GitHub Actions.
- Development runs on Windows with PowerShell 7 in the repo root `d:\Kiroween`. CI runs on `ubuntu-latest`.
- Tool check on 2026-11-17, run in `d:\Kiroween` with `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`:

| Command | Output |
|---|---|
| `node --version` | `v24.11.1` |
| `git --version` | `git version 2.52.0.windows.1` |
| `pnpm --version` | `10.34.9` |

- `corepack --version` prints `0.34.2`. Its pnpm shims (`pnpm.CMD`, `pnpm.ps1`) live in the user-level npm folder `$env:APPDATA\npm`, which is on PATH. DR-0 explains the pin.

## Packages and versions

Exact versions from `pnpm list -r --depth 0` on 2026-11-17, matching `pnpm-lock.yaml`. Shared dev tools come from the `catalog` in `pnpm-workspace.yaml`, and packages reference them as `"catalog:"`.

| Package | Version | Kind | Used by |
|---|---|---|---|
| `@types/node` | 24.19.2 | dev, catalog | core, gateway, demo-servers, spikes (all `@uninvited/*`) |
| `fast-check` | 4.10.2 | dev, catalog | core, gateway, test-setup, spikes |
| `typescript` | 7.0.2 | dev, catalog | core, gateway, demo-servers, spikes (all `@uninvited/*`) |
| `vitest` | 5.1.0 | dev, catalog | core, gateway, demo-servers, spikes (all `@uninvited/*`) |
| `@biscuit-auth/biscuit-wasm` | 0.6.0 | prod, exact | `@uninvited/authority`, `@uninvited/spikes` |
| `@modelcontextprotocol/server` | 2.4.0 | prod, exact | spikes, gateway, demo-servers |
| `@modelcontextprotocol/client` | 2.4.0 | prod (spikes, gateway), dev (demo-servers), exact | spikes, gateway, demo-servers |
| `zod` | 4.6.7 | prod, exact | spikes, gateway, demo-servers |
| `vite-plugin-wasm` | 3.6.0 | dev, exact | `@uninvited/spikes` |
| `react`, `react-dom` | 19.3.1 | prod, exact | `@uninvited/dashboard` |
| `@types/react`, `@types/react-dom` | 19.3.0 | dev, exact | `@uninvited/dashboard` |
| `@vitejs/plugin-react` | 6.3.0 | dev, exact | `@uninvited/dashboard` |
| `happy-dom` | 21.0.4 | dev, exact | `@uninvited/dashboard` |
| `@testing-library/react` | 16.3.3 | dev, exact | `@uninvited/dashboard` |
| `@testing-library/dom` | 10.4.2 | dev, exact | `@uninvited/dashboard` |
| `vite` | 8.3.8 | dev, exact | `@uninvited/dashboard`, `@uninvited/spikes` |

- The root `package.json` has no dependencies.
- `@uninvited/gateway` depends on `@uninvited/core` and `@uninvited/authority` (both `workspace:*`), the MCP SDK, and zod. The gateway has no direct Biscuit dependency. `@uninvited/demo-servers` also uses `@uninvited/core` and `@uninvited/gateway` as workspace devDependencies.
- `@uninvited/test-setup` (private, 0.0.0) holds the shared fast-check setup. Core and gateway load it through `setupFiles: ['../test-setup/src/fast-check.ts']`, not as a dependency.
- `vite` is a direct devDependency of spikes (Vite load check) and of the dashboard. Core does not depend on it. Playwright was not installed (the optional e2e task was skipped).
- `@uninvited/scenarios` depends on authority, gateway, demo-servers (all `workspace:*`) and the MCP client. `@uninvited/dashboard-server` depends on scenarios only. `@uninvited/dashboard` imports only types from `@uninvited/scenarios/trace`.
- TypeScript 7 is the native compiler. `tsc` runs a binary from an optional per-platform package (`@typescript/typescript-win32-x64` on this machine).
- Spike dependencies (Biscuit, the MCP SDK, zod, vite, vite-plugin-wasm) go into `@uninvited/spikes` only, at exact versions.

## Import paths

| Purpose | Import specifier |
|---|---|
| Biscuit (`KeyPair`, `SignatureAlgorithm`, `Biscuit`, `biscuit`, `block`, `authorizer`, builders, `PrivateKey`, `PublicKey`) | Only `packages/authority/src/biscuit-loader.ts` (`loadBiscuit()`) names `@biscuit-auth/biscuit-wasm`; it redirects stdout during the import. Spikes import it directly. |
| Biscuit type | `import type { PublicKey } from '@biscuit-auth/biscuit-wasm'` (type-only, authority only) |
| Authority API (gateway and others) | `import { createAuthority, normalizeResource, loadOrCreateRootKey, loadRootPublicKey } from '@uninvited/authority'`; the gateway never names the Biscuit package (a hygiene test enforces it) |
| MCP server class | `import { McpServer } from '@modelcontextprotocol/server'` |
| MCP client class | `import { Client } from '@modelcontextprotocol/client'` |
| In-process transport | `import { InMemoryTransport } from '@modelcontextprotocol/client'` |
| Stdio server transport | `import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'` (verified 2026-11-17 against installed typings and at runtime) |
| Low-level server | `import { Server } from '@modelcontextprotocol/server'` (verified 2026-11-17, gateway-pinning task 1.2) |
| Transport type | `import type { Transport } from '@modelcontextprotocol/server'` or from `@modelcontextprotocol/client` (both export it) |
| Stdio client transport | `import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'`; params type `StdioServerParameters` (`command`, `args`, `env`, `cwd`, `stderr`) from the same path |
| zod | `import * as z from 'zod/v4'` |
| Streamable HTTP server transport | `import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'` (gateway `http-serve.ts`, demo `echo-http.ts`); the gateway builds one per request with `sessionIdGenerator: undefined` (stateless) |
| Streamable HTTP client transport | `import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'` (gateway `upstream.ts`) |
| Host and Origin checks | `import { hostHeaderValidationResponse, originValidationResponse, localhostAllowedHostnames } from '@modelcontextprotocol/server'` (the three `http-serve.ts` imports; `validateHostHeader` is also exported) |

## Repository layout

Layout after the kiro-integration spec:

```text
.github/workflows/ci.yml   CI workflow (jobs test, docker, secrets)
.github/workflows/smoke.yml  scheduled smoke test of the live URL (every 30 minutes and on dispatch)
.kiro/                     specs/, steering/ (four files), hooks/; always committed (hackathon rule)
docs/                      kiro-journal.md (header and Day 1 summary); kiro-journal/ (one entry file per task)
packages/core/             @uninvited/core: src/index.ts; test/ (setup/fast-check.ts, *.test.ts)
packages/test-setup/       @uninvited/test-setup: shared fast-check setup (src/fast-check.ts, FC_NUM_RUNS check)
packages/authority/        @uninvited/authority src/: normalize, biscuit-loader, authority, keystore
packages/gateway/          @uninvited/gateway src/: hash-files, config, names, lockfile, pins, decision, audit, upstream,
                           authority-check, proxy, serve, init, cli, plus upstream-policy, events, events-auth, usage-store,
                           revocation-store, http-serve; bin/uninvited.mjs (fingerprint, serve [--http], approve, diff, status,
                           invite, narrow, check, revoke, init)
packages/demo-servers/     @uninvited/demo-servers: crypt-files and mailer-export servers (src/), echo-http.ts (in-process HTTP
                           MCP server on 127.0.0.1 for tests), servers/ behavior modules
                           (crypt-files, crypt-files-changeling), stdio entries (src/*-stdio.ts), test/
packages/scenarios/        @uninvited/scenarios: three scripted agents, five scenarios, runner, formatter, CLI (src/cli.ts,
                           bin/scenario.mjs); src/trace.ts holds the wire types (export ./trace)
apps/dashboard-server/     @uninvited/dashboard-server: sandboxed node:http server with SSE, limits, static files (src/main.ts);
                           src/tracker/ (config, scheduler, routes): `/tracker` and `/tracker.rss`, enabled by TRACKER_SERVERS
packages/gateway/src/webhooks/  change-watch webhooks: types, classify, sign (`v1=<hex>`, X-UnInvited-Signature/-Timestamp),
                           payload (generic, Slack, Discord), dispatcher (bounded queue, retries), local-store
                           (.uninvited/webhooks.json), attach; hosted storage in hosted/ (webhooks table, tracker-store.ts)
action/                    composite GitHub Action running `uninvited diff --ci` (action.yml, README.md)
apps/dashboard/            @uninvited/dashboard: Vite + React page (src/, test/); builds to dist/. Second entry console.html
                           (src/console/, vite.console.config.ts, `build:console`) builds to packages/gateway/console-ui/
packages/gateway/src/console/  `uninvited ui`: backend.ts (ConsoleBackend), types.ts (export ./console-types), server, guard,
                           session, static, routes, http, cli-ui; local/ (LocalBackend: servers, tools, invitations, audit,
                           live, connect, usage); invitation-spec.ts (shared with the invite/narrow CLI)
packages/gateway/console-ui/  built console assets; git-ignored; in `files`; built by `prepack`
Dockerfile, .dockerignore  dashboard image (two node:24-slim stages, non-root, HEALTHCHECK on /healthz)
docs/deploy.md             build/run commands, env variables, Fly.io and Render notes
scripts/hooks/             Node built-ins only: run-core-tests.mjs (test-core-on-save hook), check-mcp-routing.mjs
                           (SessionStart hook .kiro/hooks/check-mcp-routing.json); guard-write.mjs, guard-write-lib.mjs (+ .d.mts)
                           (PreToolUse write guard, .kiro/hooks/uninvited-write-guard.json, ships enabled: false);
                           task-start.mjs, task-end.mjs, task-hook-lib.mjs (+ .d.mts) (PreTaskExec/PostTaskExec launchers,
                           .kiro/hooks/uninvited-task-start.json and -end.json, ship enabled: false)
packages/gateway/src/      task-scope.ts (pure scope derivation from tasks.md), task-token.ts (task-scope, task-start,
                           task-end commands); state in .uninvited/task-token and .uninvited/task-state.json (git-ignored)
scripts/                   Node built-ins only: scan-secrets.mjs, secret-scan-lib.mjs (+ .d.mts), secret-scan-allow.json
                           (history-wide secret scan); smoke.mjs, smoke-lib.mjs (+ .d.mts) (smoke test of a deployment URL)
docs/freeze.md             feature freeze, dependency audit result, action pinning outcome
power/                     Kiro Power: plugin.json, mcp.json, skills/uninvited-setup/SKILL.md (import from the Powers panel)
docs/kiro-demo.md          demo steps and the manual Kiro checklist
spikes/                    @uninvited/spikes: private, throwaway; biscuit/, mcp/, vite-check/, EVIDENCE.md logs
```

Root files: `uninvited.config.json` (gateway config: upstream servers, lockfile and audit log paths), `package.json` (pnpm pin, scripts, no dependencies), `pnpm-workspace.yaml` (globs `packages/*`, `apps/*`, `spikes`, and the catalog), `pnpm-lock.yaml`, `tsconfig.base.json`, `.nvmrc` (`24`), `.editorconfig`, `.gitattributes`, `.gitignore`, `LICENSE`, `README.md`.

`spikes/` is isolated from `packages/*`. pnpm's isolated linker (`publicHoistPattern: []`) keeps spike dependencies in `spikes/node_modules`, off core's resolution path. Core imports nothing from `spikes/` or from any spike dependency.

## Commands (PowerShell)

```powershell
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'   # once per shell, before any pnpm command
pnpm install                                  # CI runs pnpm install --frozen-lockfile
pnpm test                                     # vitest run in every package
pnpm -r typecheck                             # tsc --noEmit in every package
pnpm --filter @uninvited/core test            # one package
pnpm --filter <pkg> exec vitest run <files>   # only some test files
pnpm scenario <name>                          # builds scenarios, prints one scripted trace (exit 0, 1 error, 2 usage)
pnpm spike                                    # Biscuit spike CLI: an ALLOW line, a DENY line, exit code 0
pnpm --filter @uninvited/spikes spike:vite    # Vite load check for Biscuit
$env:FC_NUM_RUNS = '1000'; pnpm --filter @uninvited/core test; Remove-Item Env:FC_NUM_RUNS
node scripts/hooks/run-core-tests.mjs; $LASTEXITCODE   # what the test-core-on-save hook runs
node packages/gateway/bin/uninvited.mjs task-scope <tasks.md> <taskId> [--json]   # prints the derived write scope; no key, no file; exit 0 non-empty, 1 empty, 2 bad input
node packages/gateway/bin/uninvited.mjs task-start <tasks.md> <taskId> [--workspace-wide] [--expires 30m] [--max-calls 100] [--dir <path>] [--config <path>] [--key-dir <path>]   # mints a kiro__write invitation; expiry max 4h, max-calls max 1000; exit 0 minted, 1 empty scope, 2 bad input, 3 key/file error; --unlocated is internal (hook only)
node packages/gateway/bin/uninvited.mjs task-end [--dir <path>] [--config <path>] [--key-dir <path>]   # revokes the task invitation, deletes .uninvited/task-token; "no active task" exits 0
node packages/gateway/bin/uninvited.mjs check <token> <alias__tool> <path> --config <path> --spend   # --spend charges call budgets after ALLOW; DENY budget exits 1, store error exits 3
node scripts/scan-secrets.mjs [--repo <dir>]   # scans all git history; prints rule, commit, path, line (never the match); exit 0 clean, 1 findings or git failure, 2 usage
node scripts/smoke.mjs https://uninvited.onrender.com   # four checks, PASS/FAIL lines; exit 0 all pass, 1 a failure, 2 bad URL
node packages/gateway/bin/uninvited.mjs serve|approve|diff|status --config uninvited.config.json
node packages/gateway/bin/uninvited.mjs invite|narrow|check ...   # mint, narrow, and test invitations (see README)
node packages/gateway/bin/uninvited.mjs serve --http [--port N] [--host H]   # POST /mcp (stateless) and GET /events; PORT and HOST are fallbacks; ALLOWED_HOSTS needed off loopback
node packages/gateway/bin/uninvited.mjs revoke <token|128-hex-id> [--config <path>]   # appends to <revocationDir>/revoked.txt
node packages/gateway/bin/uninvited.mjs diff --ci [--config <path>]   # markdown drift report on stdout (and $GITHUB_STEP_SUMMARY); exit 0 matches the lockfile, 1 drift, unapproved identity, or unreachable server
# env (hosted): TRACKER_SERVERS (JSON [{alias,url}], max 20, ships empty), TRACKER_INTERVAL_MS (default 3600000, 60000 to 86400000), WS_MAX_WEBHOOKS (default 10)
pnpm --filter @uninvited/dashboard build:console   # build the console UI into packages/gateway/console-ui/ (before `ui`; `prepack` runs it)
node packages/gateway/bin/uninvited.mjs ui [--config <path>] [--port N]   # loopback console; one stdout line with the #secret= URL; access log on stderr; exit 2 on bad args
node packages/gateway/bin/uninvited.mjs init [--config <path>] [--force]   # starter config + mcp.json entry on stdout; never overwrites without --force
$env:UNINVITED_TOKEN = '<invitation>'; $env:UNINVITED_SESSION = '<id>'   # read by `serve`; session defaults to random
```

- Every `test` script is `vitest run`. Never start watch mode, because it does not exit.
- `FC_NUM_RUNS` defaults to 100 and CI sets 200. Any value other than a positive integer fails the run on purpose (see `testing.md`).

## Kiro hook and Power facts

Verified 2026-11 from official pages (kiro-integration spec). Items not verified are in the checklist in `docs/kiro-demo.md`.

- Hook file `.kiro/hooks/<id>.json`: `version: "v1"`, `hooks[]` with `name`, `description`, `trigger` (PascalCase), `matcher`, `action {type, command}`, `timeout` (seconds, default 60), `enabled`. The command runs in the project root. Source: [Hooks](https://kiro.dev/docs/hooks/).
- `PreToolUse` matcher: a tool ID, a category (`read`, `write`, `shell`, `web`, `spec`), `@mcp` or `@<server>`, or a regex over tool IDs. A plain name is a regex. MCP tool IDs look like `mcp_<server>_<tool>`. Source: [Hook types](https://kiro.dev/docs/hooks/types/).
- Event JSON arrives on stdin with `hook_event_name`, `cwd`, `session_id`, `tool_name`, `tool_input`. Source: [Hook types](https://kiro.dev/docs/hooks/types/).
- Exit 0 adds stdout to context. Any other exit code sends stderr to the agent, and a `PreToolUse` call is blocked. This project uses exit 2 for every block. Source: [Hook actions](https://kiro.dev/docs/hooks/actions/).
- Power: a folder with `plugin.json` (`$schema` `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`, kebab-case `name`, `version`, `description`, `author.name`, `keywords`), optional `mcp.json` (`$schema` `.../mcp.schema.json`, `mcpServers`, `${VAR}` in `env`) and `skills/<name>/SKILL.md`. Kiro prefixes installed server names (`power-<power>-<server>`). Import: Powers panel, Add Custom Power. Source: [Create powers](https://kiro.dev/docs/powers/create/).
- Not verified: the IDE `write` tool's `tool_name` and path field (the guard accepts `path`, `file_path`, `filePath`), `${VAR}` expansion inside `args`, and whether a hook can ship inside a Power (no documented field, so it does not).
- The write guard covers `write` only, never `shell` (security invariant 9). Agents cannot write `.kiro/settings/`, so `init` prints the entry and the user pastes it.
## Conventions

- ESM only: every `package.json` sets `"type": "module"`.
- Compiler settings come from `tsconfig.base.json` (strict, ES2022, NodeNext, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `skipLibCheck`). The base sets `types: []`, so each package lists the types it needs, such as `"types": ["node"]`.
- Relative imports use the `.js` suffix in `packages/*` (`../src/index.js`) and the `.ts` suffix in `spikes/` (`./scenario.ts`), because spikes run on Node's built-in type stripping.
- Erasable syntax only: no `enum`, `namespace`, or constructor parameter properties. Use unions and `as const` objects. Import types with `import type`.
- Change shared tool versions in the catalog only. Pin pre-1.0 and security-relevant packages (Biscuit, the MCP SDK) to exact versions (`--save-exact`).
- pnpm 10 skips dependency build scripts. Allow one in `onlyBuiltDependencies` only if the package fails without it, and record why.
- No secrets in code or logs (see `security-invariants.md`).

## Windows rules

- Set environment variables with `$env:NAME = 'value'` and remove them with `Remove-Item Env:NAME`. The POSIX form `NAME=value cmd` does not work in PowerShell.
- Hook commands are `node <script>.mjs`, never bash, `.sh`, or `.ps1` scripts.
- On Windows, `pnpm` started from Node runs the `pnpm.CMD` shim. Since CVE-2024-27980, Node refuses to spawn `.cmd` and `.bat` files without `shell: true` (`EINVAL`). Node 24 deprecates an args array combined with `shell: true` (DEP0190), so spawn one constant command string and never interpolate input into it (see `scripts/hooks/run-core-tests.mjs`).
- Hook scripts give the child no stdin (`'ignore'`), set `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` and `NO_COLOR=1`, find the repo root from `import.meta.url`, and forward the child's exit code (1 if it cannot start or a signal stops it). A hook timeout does not stop the grandchildren on Windows (`cmd.exe`, pnpm, Vitest), so check Task Manager for leftover `node` processes.
- Build paths with `node:path` and `node:url` (`fileURLToPath(new URL('../', import.meta.url))`). Path regexes accept both separators (`[\\/]`).
- The system gitconfig sets `core.autocrlf=true`. The repo's `.gitattributes` (`* text=auto eol=lf`) overrides it, and `.editorconfig` sets `end_of_line = lf`. Write files with LF line endings.
- Never write to `D:\Program Files\nodejs\`, because it needs admin rights. Don't install or upgrade global tools without asking the user.
- Terminal output on this machine ends with a `(base)` line from a conda prompt in the PowerShell profile. It is not part of any command's output, so leave it out of evidence logs.

## CI

`.github/workflows/ci.yml` and `.github/workflows/smoke.yml` pin each action to a commit SHA with the release tag in a trailing comment (`uses: owner/repo@<sha> # <tag>`). SHAs were resolved with `gh api` on 2026-11-22 from the latest releases:

| Action | Tag | Pinned release |
|---|---|---|
| `actions/checkout` | `v7` | v7.0.1 |
| `pnpm/action-setup` | `v6` | v6.1.1 |
| `actions/setup-node` | `v7` | v7.1.0 |

- Triggers: push to `main` and `pull_request`. Permissions: `contents: read` only. Three `ubuntu-latest` jobs (`test`, `docker`, `secrets`), each with `timeout-minutes: 15`; a newer run on the same ref cancels the older one.
- The `secrets` job checks out with `fetch-depth: 0`, sets up Node from `.nvmrc`, and runs `node scripts/scan-secrets.mjs`. Deliberate exceptions live in `scripts/secret-scan-allow.json`, each with a `reasons` entry.
- `smoke.yml` runs `node scripts/smoke.mjs https://uninvited.onrender.com` on cron `*/30 * * * *` and on `workflow_dispatch`, with `permissions: contents: read` and `timeout-minutes: 5`. GitHub may delay scheduled runs. Scheduled workflows run only from the default branch.
- Steps in order: checkout; `pnpm/action-setup` with no `version` input (its README says `version` is optional when `package.json` has `packageManager`); `actions/setup-node` with `node-version-file: .nvmrc` and `cache: pnpm`; `pnpm install --frozen-lockfile`; `pnpm -r typecheck`; `pnpm test` with `FC_NUM_RUNS: "200"`.
- `pnpm/action-setup` must stay before `actions/setup-node`, because `cache: pnpm` needs pnpm on the PATH.
- A second job, `docker` (`ubuntu-latest`, 15 minutes), runs `docker build -t uninvited-dashboard:ci .` from the repo root. The image is built only in CI; Docker may not be installed locally.
- CI resolution: CI has no build step before typecheck and test. Every new package's `tsconfig.json` `paths` and `vitest.config.ts` `resolve.alias` must map every workspace package it imports, directly or through another package's source, to that package's `src/index.ts`. Add them in the task that adds the import, and check with `pnpm -r typecheck` and the package tests without running `build`.
- Commit `pnpm-lock.yaml` with every dependency change, or `--frozen-lockfile` fails.
- CI runs only after the user adds a remote and pushes. To update an action, resolve the new tag to its commit SHA (follow annotated tags to the commit) and change the SHA and the comment together.

## Git commits

- Commit each finished piece of work (a feature, fix, test, or doc change) as soon as its checks pass. Never batch a day's work into one commit, and never put day numbers in commit messages; day progress lives in the roadmap and `docs/kiro-journal/`.
- Subject line in Conventional Commits form, imperative, under 72 characters: `type(scope): summary`. Types: `feat`, `fix`, `test`, `docs`, `chore`, `ci`, `refactor`. Scopes: `core`, `gateway`, `spikes`, `steering`, `kiro`, `spec`, `ci`. Add a short body when the reason isn't obvious.
- Run `git status --short` first, stage by explicit path (never `git add -A` or `git add .`), and keep `pnpm-lock.yaml` in the same commit as the dependency change it records.
- Never push, rewrite pushed history, or change git config without the user's approval.

## Decision records

Each record has a status with its date, a decision, a reason, evidence, and consequences. Evidence quotes a short excerpt of real Day 1 output and names the `spikes/*/EVIDENCE.md` entry (E1, E2, ...) that holds the full log.

### DR-0: Which pnpm version, and why pin it through `packageManager`?
- Status: Decided 2026-11-17
- Decision: Pin pnpm 10.34.9 with `"packageManager": "pnpm@10.34.9"` in the root `package.json`, launched locally through the Corepack 0.34.2 shims.
- Reason: Corepack 0.34.2 starts any pnpm version 6.0.0 or later by running its `bin/pnpm.cjs`, but pnpm 11 and later replaced that file with `bin/pnpm.mjs`, so without a pin Corepack picks npm's `latest` (12.21.0) and fails. pnpm 10.34.9 (published 2026-10-25) is the newest 10.x release (`latest-10` dist-tag) and still ships `bin/pnpm.cjs`. Corepack locally and `pnpm/action-setup` in CI both read `packageManager`, so both run the same pnpm.
- Evidence (inline, because no spike log covers DR-0; all from 2026-11-17):
  - `pnpm --version` in `d:\Kiroween` with `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'` gave `10.34.9`, re-run in task 5.2. `corepack --version` gave `0.34.2`.
  - Before the pin existed, Corepack picked pnpm 12.21.0 and failed with `Cannot find module '...\corepack\v1\pnpm\12.21.0\bin\pnpm.cjs'` (`MODULE_NOT_FOUND`).
  - Corepack 0.34.2's `dist/lib/corepack.cjs` maps pnpm `">=6.0.0"` to `bin: { pnpm: "./bin/pnpm.cjs" }`.
  - `npm view pnpm@11.28.12 bin engines` gave `"pnpm": "bin/pnpm.mjs"` and `"node": ">=22.13"`, so Node 24 is not the blocker. `npm view pnpm@10.34.9 bin engines` gave `"pnpm": "bin/pnpm.cjs"` and `"node": ">=18.12"`.
  - `corepack enable pnpm` failed with `EPERM: operation not permitted, open 'D:\Program Files\nodejs\pnpm'`, so the shims were installed with `corepack enable --install-directory "C:\Users\user\AppData\Roaming\npm" pnpm`.
- Consequences:
  - Keep the `packageManager` field, and don't move to pnpm 11 or later while Corepack is 0.34.2. Revisit DR-0 when Node or Corepack changes.
  - Set `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'` in every shell and child process that runs pnpm.
  - Without admin rights, install the shims into a user-level folder on PATH with `--install-directory`, as above.
  - If the shim fails, try `corepack pnpm@10.34.9 --version`, then ask the user before any global install.
  - Node 25 and later no longer bundle Corepack. On those versions, run `npm install -g corepack` first.

### DR-1: Biscuit or macaroons? Includes the Vitest and Vite load results
- Status: Decided 2026-11-17
- Decision: Use Biscuit (`@biscuit-auth/biscuit-wasm` 0.6.0, exact). No macaroon fallback.
- Reason: `pnpm spike` printed ALLOW and DENY on plain Node. Vitest 5.1.0 loads it with the default config. A Vite 8 build bundles it.
- Evidence:
  - spikes/biscuit/EVIDENCE.md E2: `ALLOW  crypt-files/read_file /case/42/notes.md`, then a logic `DENY` for `/hr/salaries.csv`, exit 0.
  - E3: `Tests  3 passed (3)` with no worker flag and no plugin. E4: Vite 8.3.8 built with and without `vite-plugin-wasm`, both emitting a 2.35 MB `.wasm` (`biscuit_bg-DyvGvTw4.wasm  2,353.82 kB`). It was not loaded in a browser.
  - E5: Property 4 passed 100 runs in 352 ms.
  - Timing: the box restarted for task 8.2. ALLOW/DENY came at minute 141 from the original start (minute 19 from the restart). The extra time went to research and a cancelled run, not to Biscuit failures.
- Consequences:
  - Call `authorizeWithLimits({ max_time_micro: 1_000_000 })`. The first authorization in a process took about 22 ms, over the 20 ms default of `authorize()` (risk R11, E2).
  - A thrown error is a plain object. Only `FailedLogic` holding `Unauthorized` or `NoMatchingPolicy` counts as `logic`; everything else is `error`.
  - A request value starting with `ed25519/` panics in Rust and surfaces as `reason: 'error'` (E2). Reject or normalize such values before the authorizer.
  - Pass request values as `${value}` template parameters (bound as `{param_i}`), never inside quotes. This keeps security invariant 10.
  - Verified 2026-11-18 (authority task 1.1): `addCodeWithParameters(code, params, {})` exists on `BiscuitBuilder`, `BlockBuilder`, and `AuthorizerBuilder` and binds `{name}` placeholders. A JS number binds as an integer in `$t < {n}` (no `BigInt` needed; `BigInt` also works). `PrivateKey.toString()`/`fromString(hex)` round-trip. `PublicKey.toString()` returns `ed25519/<hex>`, but `PublicKey.fromString(hex, SignatureAlgorithm.Ed25519)` accepts only the hex part, so strip the `ed25519/` prefix. Tokens use `builder.build(privateKey)`, `token.appendBlock(blockBuilder)`, `toBase64()`, `Biscuit.fromBase64(text, publicKey)`, and `token.countBlocks()` (authority block included).

### DR-2: MCP SDK v1 or v2, with exact import paths for the server, client, in-process transport, stdio server transport, and zod
- Status: Decided 2026-11-17
- Decision: MCP SDK v2: `@modelcontextprotocol/server` and `@modelcontextprotocol/client` 2.4.0, with zod 4.6.7 (all exact). Import specifiers are in "Import paths".
- Reason: Both packages are stable 2.x on `latest`, and the SDK docs describe an in-process client-server pair (`InMemoryTransport.createLinkedPair()`). v1 (`@modelcontextprotocol/sdk` 1.32.2) was not needed.
- Evidence: spikes/mcp/EVIDENCE.md E1 (versions, docs links) and E2: `listTools` returned only `greet`, and `callTool` returned `Hello, Ada!`. `McpServer`, `Client`, `InMemoryTransport`, and `zod/v4` were checked against the installed typings in task 9.2. `StdioServerTransport` was checked in tool-identity task 1.2.
- Consequences:
  - `registerTool` takes `inputSchema: z.object({...})`, a zod object.
  - `createLinkedPair` connects only 2025-era instances, which is fine for the local gateway.
  - The `@modelcontextprotocol/server/stdio` specifier is verified (task 1.2).
  - `registerTool(...).update({ description })` sends `notifications/tools/list_changed` by itself (one per update, seen over `InMemoryTransport`); `McpServer.sendToolListChanged()` sends another. A `Client` receives it through `client.setNotificationHandler('notifications/tools/list_changed', fn)` or the `listChanged` client option (debounced); after it, `listTools()` shows the new description.
  - Low-level `Server`: `new Server(info, { capabilities: { tools: { listChanged: true } } })`, then `server.setRequestHandler('tools/list', fn)` and `server.setRequestHandler('tools/call', fn)`. `server.sendToolListChanged()` returns a Promise. `McpServer.server` is the same class.
  - A request with no handler gets JSON-RPC `-32601` "Method not found". The audit hook is the instance property `server.fallbackRequestHandler = async (request, ctx) => ...` (not a constructor option); it receives `request.method`, and what it throws becomes a `-32603` error, so return the error the audit needs explicitly (not verified: a MethodNotFound-preserving throw). `fallbackNotificationHandler` is the notification equivalent.
  - `Client.setNotificationHandler('notifications/tools/list_changed', fn)` received `sendToolListChanged()` over `InMemoryTransport` (verified at runtime).
  - `Client.listResources()` returns an empty list without sending anything when the server lacks the `resources` capability; use `client.request({ method: 'resources/list', params: {} })` to test MethodNotFound.

### DR-3: Which Node flags are needed for plain Node, for Vitest, and for future `mcp.json` `args`? Does Node print experimental warnings, and on which stream?
- Status: Decided 2026-11-17
- Decision: No Node flags for plain Node, for Vitest workers, or for future `.kiro/settings/mcp.json`, so `args` is `[]` (plus the script path).
- Reason: Node 24.11.1 loads Biscuit without `--experimental-wasm-modules`. Vitest externalizes `node_modules`, so Node loads it the same way.
- Evidence: spikes/biscuit/EVIDENCE.md E1, E2, E3.
  - stderr: `ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time`.
  - stdout: `biscuit-wasm loading`, printed by Biscuit's start function when the package is imported.
- Consequences:
  - A stdio MCP server that imports Biscuit writes that stray stdout line into the JSON-RPC stream. The gateway must keep it out of the protocol stream, for example by redirecting `console.log` before the import or by keeping Biscuit in a separate process. Roadmap task 4 must check this.
  - The stderr warning is harmless to the protocol.
  - Resolved in the authority spec: Biscuit loads only through `packages/authority/src/biscuit-loader.ts`, which redirects `console.log` and `process.stdout.write` to stderr during the import. Hygiene tests in authority and gateway enforce it, and child-process and stdout-spy tests show zero stdout writes.

### DR-4: Which Node version, and why?
- Status: Decided 2026-11-17
- Decision: Node 24.11.1 locally, with `.nvmrc` set to `24`.
- Reason: It is installed, all Day 1 evidence was gathered on it, and upgrading the local install needs admin rights. Node 24 has been Maintenance LTS since 2026-10-20, with end of life on 2028-04-30. Node 26 has been Active LTS since 2026-10-28. Both are supported on the hackathon timeline.
- Evidence: `node --version` gave `v24.11.1` (Stack section). spikes/biscuit/EVIDENCE.md E2 and E3 ran on it. The LTS dates are as given in the task brief, not re-checked in a spike log.
- Consequences:
  - Biscuit 0.6.0 needs Node 22 or later (`engines`), so Node 24 qualifies.
  - Node 25 and later don't bundle Corepack (see DR-0). Revisit before moving to Node 26.
