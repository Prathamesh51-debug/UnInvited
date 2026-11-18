# Implementation Plan: gateway-pinning

## Overview

Build the pass-through MCP gateway, `uninvited.lock` pin enforcement, the `approve`/`diff`/`status` commands, and the Kiro routing hook in `@uninvited/gateway`, and extract the shared fast-check setup into `@uninvited/test-setup`. Estimated effort: about 11 hours. Run every `pnpm` command after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import `describe`, `it`, `expect` from `vitest`, use the `.js` suffix on relative imports, and tag property tests as `testing.md` says (`P3: ...` or `Property n: ...` plus the `// Feature: gateway-pinning, Property n: <title>` comment). Never pass `numRuns`. Do not write journal entries; the PreTaskExec hook does that. Commits happen only in checkpoint tasks. Never write `.kiro/settings/`. Files under `packages/gateway/src/` must follow the stdout rules in the design ("Stdout hygiene").

## Tasks

- [x] 1. Scaffolding
  - [x] 1.1 Create the shared test setup package and wire the configs (no install)
    - `packages/test-setup`: `package.json` (`@uninvited/test-setup`, private, `type: module`, catalog devDeps `fast-check`, `typescript`, `vitest`, `@types/node`; `test` and `typecheck` scripts), `tsconfig.json`, `vitest.config.ts` (`passWithNoTests: true`). Move `packages/core/test/setup/fast-check.ts` to `src/fast-check.ts` and `packages/core/test/num-runs.test.ts` to `test/num-runs.test.ts` (fix its import).
    - Point `setupFiles` in `packages/core/vitest.config.ts` at `../test-setup/src/fast-check.ts` and in `spikes/vitest.config.ts` at `../packages/test-setup/src/fast-check.ts`. Delete both old copies (`packages/core/test/setup/`, `spikes/test/setup/`). Rewrite the "Shared setup" and "fast-check" setup-file lines in `.kiro/steering/testing.md`.
    - `packages/gateway`: add exact deps `@modelcontextprotocol/server` 2.4.0, `@modelcontextprotocol/client` 2.4.0, `zod` 4.6.7, devDep `fast-check: catalog:`; add `setupFiles`, a Vitest `resolve.alias` for `@uninvited/demo-servers` to `../demo-servers/src/index.ts`, and the matching tsconfig `paths` entry; keep `include: ['test/**/*.test.ts']`.
    - _Requirements: 10.8_

  - [x] 1.2 Install and verify the SDK surface
    - Run `pnpm install` (nothing else in this wave). Confirm `pnpm-lock.yaml` changed and the pins are exact.
    - Check against installed typings in a scratch file (delete it afterward): the low-level `Server` (or `McpServer.server`) class and how to register `tools/list` and `tools/call` handlers; capability `{ tools: { listChanged: true } }`; that unregistered requests get MethodNotFound and whether a fallback request hook exists for the `method` audit event; `Server.sendToolListChanged`/notification sending; `Client.setNotificationHandler('notifications/tools/list_changed', ...)`; `StdioClientTransport` from `@modelcontextprotocol/client/stdio` (options `command`, `args`, `env`, `cwd`, `stderr`) and the `Transport` type export.
    - Record the verified imports in `.kiro/steering/tech.md` ("Import paths" and DR-2 consequences). If a name differs from the design, note the real name in the tech.md edit; the design's interfaces stay as they are.
    - Proof: `pnpm test` and `pnpm -r typecheck` (both pass with the shared setup)
    - _Requirements: 2.1, 2.3, 7.5, 10.8_

- [x] 2. Pure gateway modules
  - [x] 2.1 Config loader and name mapping
    - `packages/gateway/src/config.ts` (zod schema, `parseConfig`, `loadConfig`, `ConfigError`, path resolution against the config directory, defaults) and `src/names.ts` (`prefixName`, `splitName`).
    - `test/config.test.ts`: a valid config; each rejection (unknown key, duplicate alias, bad alias, 0 or 21 servers, 65 args, stdio without `identityDir` or `npx`, over 256 KiB, invalid JSON); defaults and path resolution.
    - `test/names.property.test.ts`: `Property 4` (aliases from the alias regex, tool names that may contain `__`).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/config.test.ts test/names.property.test.ts`
    - **Property 4: Prefixed names split back**
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 2.5**

  - [x] 2.2 Lockfile read, write, and stable serialization
    - `src/lockfile.ts`: types, zod `parseLock` (fingerprint-matches-definition check, state shape rules), `serializeLock` (sorted keys, 2 spaces, trailing newline), `readLock`, `writeLockAtomic` (temp file in the same directory, `fsync`, rename with 3 retries on `EPERM`/`EBUSY`, temp removed on failure), `LockError`.
    - `test/lockfile.test.ts` in `os.tmpdir()` dirs removed in `afterEach`: missing file gives an empty lock, corrupt file throws, hand-edited definition rejected, no `.tmp` left after success or a forced rename failure.
    - `test/lockfile.property.test.ts`: `Property 2` with generated locks (tool definitions from small JSON generators, fingerprints computed with `fingerprintTool`) built in shuffled key order.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/lockfile.test.ts test/lockfile.property.test.ts`
    - **Property 2: Lockfile round trip and stable text**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 4.6**

  - [x] 2.3 Pin evaluation and the decision function
    - `src/decision.ts`: `ReasonCode`, `CallContext`, `CheckResult`, `Check`, `AuthorityCheck` (documented seam), `decideCall` (identity plus optional authority through `combineVerdicts`; a throwing check is `DENY` with `identity_error`).
    - `src/pins.ts`: `evaluateIdentity`, `evaluateTool` (five rules, sticky quarantine, `diff` from `diffTools`), `recordObservation`, `approveServer`.
    - `test/pins.test.ts`: each rule, sticky quarantine after a change and change back, `recordObservation` never creates `approved`, `approveServer` for all and for one tool. `test/decision.test.ts`: identity only, a stub authority that denies, a stub that throws, no checks gives DENY.
    - `test/pins.property.test.ts`: `Property 3`, generating pins (none, pending, approved, quarantined) and definitions that equal or differ from the pin.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/pins.test.ts test/decision.test.ts test/pins.property.test.ts`
    - **Property 3: A tool is approved only when identity, pin, and fingerprint all match**
    - **Validates: Requirements 3.1, 3.2, 3.3, 5.3, 5.4, 6.2, 6.3, 6.4, 6.5**

  - [x] 2.4 Audit log
    - `src/audit.ts`: `AuditEvent`, `AuditSink`, `createFileAuditSink` (`appendFile`, one JSON line, creates the directory), `createArgsDigester` (HMAC-SHA256, 32 random bytes per process, first 16 hex chars, `unhashable` on `CanonicalizeError`), a helper that builds the truncated `diff` field.
    - `test/audit.test.ts` in a temp dir: one line per event, valid JSON, digest stable within one digester and different across two, `diff` values cut to 200 characters, a write failure reports to stderr and does not throw.
    - `test/audit.property.test.ts`: `Property 5` (arguments with a unique marker never appear in the serialized event).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/audit.test.ts test/audit.property.test.ts`
    - **Property 5: Audit events never hold argument values**
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**

- [x] 3. Gateway runtime
  - [x] 3.1 Upstream manager
    - `src/upstream.ts`: `UpstreamConnector`, `defaultConnector` (`StdioClientTransport`; `http` rejects with `transport_unsupported`), `resolveIdentity` (local via `hashServerFiles`, npx, `identity_error` with the reason as detail), `listAllTools` (cursor loop, 10 pages and 500 tools at most).
    - `test/upstream.test.ts`: identity of a temp `identityDir` changes when a file changes; an unpinned `npx` command gives `identity_error`; `listAllTools` follows a cursor against a small `McpServer` over `InMemoryTransport`; the default connector for `http` rejects. No process is spawned.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/upstream.test.ts`
    - _Requirements: 5.1, 5.2_

  - [x] 3.2 Proxy: start, list, call, denied-call results
    - `src/proxy.ts`: `createGateway` with `start`, `connect`, `close`, `idle` (resolves at once for now). Per design: identity before launch and `identity` audit events; `tools/list` returns approved tools under Prefixed_Names and writes `recordObservation` and the `list` event; `tools/call` follows steps 1 to 5 (re-list, fresh lock read, `decideCall`, forward, audit); denied-call texts with "Not who you invited" naming fields only; `lock_invalid` fail-closed; only `tools` capability with only the two handlers; `method` audit event for other requests.
    - `test/proxy.test.ts` with an injected in-memory connector, a demo `createCryptFilesServer`, a temp config and lock: approved list and call work with prefixed names, hidden pending tool, ALLOW call result unchanged, capabilities are `tools` only, `initialize` and `ping`, audit lines for list and call.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/proxy.test.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.4, 3.5, 5.5, 5.6, 6.1, 6.6, 7.1, 7.2, 8.1_

  - [x] 3.3 `list_changed` handling and every deny path
    - In `src/proxy.ts`: the Dirty_Flag, the refresh (list, evaluate, `recordObservation`, `refresh` audit event, clear flag, notify the agent), `idle()` waiting for pending refreshes, other upstream notifications dropped.
    - `test/deny-paths.test.ts`: unknown tool; unknown alias; `resources/list`, `prompts/list`, `sampling/createMessage` through raw `client.request` give MethodNotFound and a `method` event; pending; quarantined; changed tool with sticky quarantine and the audit `diff`; identity mismatch via the code changeling in a temp copy (upstream connector never called); `list_changed` with the upstream re-list held on a deferred promise, so a call in that window is denied `relist_required`, then allowed after approval; corrupt lock; error texts contain "Not who you invited" and never the changed description.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/deny-paths.test.ts test/proxy.test.ts`
    - _Requirements: 2.3, 5.3, 5.4, 6.3, 6.4, 7.2, 7.3, 7.4, 7.5, 7.6, 8.2_

  - [x] 3.4 P3: gateway model test
    - `test/gateway.property.test.ts`: `P3` as in the design's Testing Strategy: a one-alias gateway over a fake upstream `McpServer` (tools `t1`, `t2`, `t3`, call counter) on `InMemoryTransport.createLinkedPair()`, a temp-dir lock, and fast-check commands `List`, `Call`, `Change` (fresh description, then `gateway.idle()`), `Approve` (`approveServer` on the lock), run with `fc.asyncModelRun`. Assert after each command: the upstream counter rises if and only if the model says approved and unchanged; `List` equals the model's approved set; a denied call is `isError`. Fresh gateway and temp dir per run, cleaned up.
    - Title starts with `P3:`; no `numRuns`; no process spawned.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/gateway.property.test.ts`
    - **Property 1: P3 The gateway forwards only approved, unchanged tools**
    - **Validates: Requirements 3.5, 6.1, 7.7**

- [ ] 4. Serve entry and CLI
  - [x] 4.1 Stdio entry, exports, demo config, README, hygiene test
    - `src/serve.ts` (load config, start gateway, `StdioServerTransport`, SIGINT/SIGTERM close, `console.error` only; `--config` parsing), `bin/uninvited.mjs` (`serve` goes to `dist/serve.js`, other commands to `runCli`), `src/index.ts` exports for the new modules (this task owns `index.ts`).
    - Root `uninvited.config.json` (aliases `crypt` and `mail` over the demo servers' `dist/` stdio entries, `identityDir` set) and a README "Use with Kiro" section with the example `mcp.json`, the build, copy, `approve`, and restart steps, and the note that agents cannot write `.kiro/settings/`.
    - `test/hygiene.test.ts` (scan `src/` for forbidden stdout use and a static Biscuit import) and `test/demo-config.test.ts` (`loadConfig` accepts the root config).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hygiene.test.ts test/demo-config.test.ts`, then `pnpm --filter @uninvited/gateway build`
    - _Requirements: 1.1, 2.6, 10.6_

  - [x] 4.2 CLI approve, diff, status
    - Extend `src/cli.ts`: `runCli(argv, io, deps?)` returns `0 | 1 | 2 | 3`; `--config` parsing; `approve`, `diff`, `status` per the design table and exit codes (header comment documents them); `fingerprint` unchanged. This task owns `cli.ts`.
    - `test/cli-pinning.test.ts` with temp config, temp lock, and an injected in-memory connector: first `approve`, partial `approve <alias> <tool>`, `approve` after a changed description (prints the `~ description` line), `diff` and `status` exit codes 0 and 1, identity-mismatch `diff` that never calls the connector, unknown alias (2, empty stdout), failing connector (3, lock untouched), `approve <alias> <tool>` on an unapproved identity (2).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/cli-pinning.test.ts test/cli.test.ts`
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8_

  - [-] 4.3 Checkpoint: verify and commit the gateway
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - `git status --short`; leave `.vscode/` untracked; stage by explicit path; commit separately: `docs(spec): add gateway-pinning spec`; `refactor(core): extract shared fast-check setup into test-setup` (test-setup, core and spikes configs and removed copies, `testing.md`; use scope `spikes` only for spikes-only files); `chore(gateway): add MCP SDK, zod, and fast-check dependencies` (gateway `package.json`, config files, `pnpm-lock.yaml`, `tech.md` import paths); `feat(gateway): add config, lockfile, pin evaluation, decision, and audit`; `feat(gateway): proxy tools with pin enforcement and list_changed blocking`; `feat(gateway): add serve entry and approve, diff, status commands` (with `uninvited.config.json` and `README.md`). Never push, never `git add -A`.
    - _Requirements: 1.1, 4.1, 6.2, 7.7, 9.1, 10.8_

- [ ] 5. Kiro integration
  - [~] 5.1 Routing check script and hook
    - `scripts/hooks/check-mcp-routing.mjs` (Node built-ins only; root from `import.meta.url`; path override in `argv[2]`; routed rule, `disabled` skip, three output cases; exit 0 on every path, including a caught exception) and `.kiro/hooks/check-mcp-routing.json` (`SessionStart`, `node scripts/hooks/check-mcp-routing.mjs`, `timeout: 10`). Kiro asks the user to approve the new hook file; that is expected. Write only this one hook file.
    - `packages/gateway/test/check-mcp-routing.test.ts`: run the script with `execFile(process.execPath, ...)` on temp `mcp.json` files: all routed (empty stdout), one bypassing server (warning names it), a disabled bypassing server (empty), missing file (empty), invalid JSON, no `mcpServers`; every case exits 0.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/check-mcp-routing.test.ts`
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.7_

  - [ ]* 5.2 Write a stdio smoke test
    - `test/serve.smoke.test.ts`: spawn `node bin/uninvited.mjs serve --config <temp config>` over the built demo servers with the SDK's stdio client, approve through `runCli` first, list tools, call `crypt__read_file`, check that nothing but JSON-RPC arrives on stdout, close. Skip with a clear message when `dist/` is missing.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/serve.smoke.test.ts`
    - _Requirements: 2.6, 7.1_

- [ ] 6. Final checkpoint
  - [~] 6.1 Checkpoint: verify, commit, and push
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - Update `.kiro/steering/tech.md` (repository layout: `packages/test-setup`, gateway modules, `uninvited.config.json`; packages table: gateway's SDK and zod pins and test-setup).
    - `git status --short`; stage by explicit path; leave `.vscode/` untracked; commit separately: `feat(kiro): add SessionStart hook that checks MCP routing` (script, hook file, test); `test(gateway): add stdio smoke test` (only if 5.2 was done); `docs(steering): record test-setup and gateway modules in tech.md`.
    - Run `git push` to `origin` (the user approved this; no force push), then `gh run list -R Prathamesh51-debug/UnInvited --limit 1` and report the CI status.
    - _Requirements: 10.1, 10.7, 10.8_

## Notes

- Task 5.2 is optional. Every property test (P3, Properties 2 to 5) and every deny-path test is required.
- Each task's proof command runs only its own test files, so tasks in the same wave do not collide. Only 4.1 edits `src/index.ts` and only 4.2 edits `src/cli.ts`; 3.2 and 3.3 both edit `proxy.ts` and sit in different waves.
- No test spawns an upstream process. The only spawns are the hook-script test (`node`) and the optional smoke test.
- Pending authority work (Biscuit) uses the `AuthorityCheck` seam in `decision.ts`; the design records how to load Biscuit without writing to stdout.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "2.2"] },
    { "id": 3, "tasks": ["2.3"] },
    { "id": 4, "tasks": ["2.4", "3.1"] },
    { "id": 5, "tasks": ["3.2"] },
    { "id": 6, "tasks": ["3.3"] },
    { "id": 7, "tasks": ["3.4", "4.1", "4.2"] },
    { "id": 8, "tasks": ["4.3"] },
    { "id": 9, "tasks": ["5.1"] },
    { "id": 10, "tasks": ["5.2"] },
    { "id": 11, "tasks": ["6.1"] }
  ]
}
```
