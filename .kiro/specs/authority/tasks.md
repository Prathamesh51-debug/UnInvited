# Implementation Plan: authority

## Overview

Build `@uninvited/authority` (Biscuit loader, path normalization, invitations, root-key store), wire the authority check into the gateway (config, decision, audit, proxy, serve), and add the `invite`, `narrow`, and `check` commands. Estimated effort: about 10 hours. Run every `pnpm` command after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import `describe`, `it`, `expect` from `vitest`, use the `.js` suffix on relative imports, and tag property tests as `testing.md` says (`P1: ...`, `NORM: ...`, `P3: ...`, or `Property n: ...` plus the `// Feature: authority, Property n: <title>` comment). Never pass `numRuns`. Do not write journal entries; the PreTaskExec hook does that. Commits happen only in checkpoint tasks, and agents run each git command as its own step (never one combined edit, commit, and push command). Never write `.kiro/settings/`. Tests never touch the real `~/.uninvited`: pass a temp directory and never call `defaultKeyDir()`. Biscuit is imported only in `packages/authority/src/biscuit-loader.ts`. Code that builds Datalog passes values as parameters of a constant code text.

## Tasks

- [x] 1. Scaffolding
  - [x] 1.1 Create the authority package, wire the gateway configs, install, and verify the Biscuit surface
    - `packages/authority`: `package.json` (`@uninvited/authority`, private, `type: module`, exact dependency `@biscuit-auth/biscuit-wasm` 0.6.0, catalog devDeps `@types/node`, `fast-check`, `typescript`, `vitest`; `build`, `test`, `typecheck` scripts, same `exports` shape as core), `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts` (`include: ['test/**/*.test.ts']`, `setupFiles: ['../test-setup/src/fast-check.ts']`, `passWithNoTests: true`), and `src/index.ts` containing `export {};` (task 4.1 owns it afterwards).
    - Gateway: add `"@uninvited/authority": "workspace:*"` to `package.json` and make `build` run the core and authority builds first; add the `@uninvited/authority` alias in `vitest.config.ts` and the `paths` entry in `tsconfig.json`, both to `../authority/src/index.ts`.
    - Run `pnpm install` (nothing else in this wave). In a scratch script in `packages/authority` (delete it afterwards) verify against the installed package: `addCodeWithParameters(code, params, {})` is callable on the biscuit, block, and authorizer builders and binds `{name}` placeholders; a JS integer binds as an integer in `$t < {n}` (if not, record that integers must be `BigInt`); `PrivateKey.toString()`/`fromString` and `PublicKey` round-trip; the token exposes a block count. Record results and the import specifiers in `.kiro/steering/tech.md` ("Import paths" and DR-1 consequences); keep the design's interfaces as they are.
    - Proof: `pnpm install` then `pnpm -r typecheck` (passes, lockfile updated, pins exact)
    - _Requirements: 3.5, 7.4_

- [x] 2. Pure modules
  - [x] 2.1 Resource normalization and the NORM property
    - `packages/authority/src/normalize.ts`: `normalizeResource`, `normalizePrefix`, `ResourceReason`, `MAX_RESOURCE_LENGTH` per the design (reject, never rewrite; first matching rule wins).
    - `test/normalize.test.ts`: one example per reason code, the accepted examples (`/case/42/a.md`, `/case/42/`, `/`), `%2F`, `%5c`, `%252F` in mixed case, NUL, `/case/42/../../hr/x`, `/case//x`, trailing dot-and-space segment, 1025 characters, prefix without trailing `/`.
    - `test/normalize.property.test.ts`: `NORM` as in the design Testing Strategy (pure part: accepted and `startsWith(prefix)` implies `path.posix.normalize(p).startsWith(prefix)`, no `.`/`..` segment, once- and twice-decoded paths stay inside).
    - Update the "Generators" section of `.kiro/steering/testing.md`: NORM now exists, so generators may use hostile segments with it; keep the Safe_Segment rule for tests that bypass the normalizer.
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/normalize.test.ts test/normalize.property.test.ts`
    - **Property 2: NORM An accepted path stays inside its prefix**
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9**

  - [x] 2.2 Safe Biscuit loader and hygiene tests
    - `src/biscuit-loader.ts`: `loadBiscuit` (cached promise; save and redirect `console.log` and `process.stdout.write` to stderr; `await import('@biscuit-auth/biscuit-wasm')`; restore in `finally`; reject with `LoaderError`), `BiscuitModule` type.
    - `test/hygiene.test.ts`: scan authority `src/` for a runtime static import of the Biscuit package (`import type` allowed), and for `import('@biscuit-auth/biscuit-wasm')` outside `biscuit-loader.ts`.
    - `test/loader.test.ts` (nothing else imports Biscuit in this file before the spies): spy on `process.stdout.write` and `process.stderr.write`, call `loadBiscuit` twice, assert zero stdout writes, that the start-up line reached stderr, that both functions are restored, that the second call returns the same promise, and (with an injected failing importer) that restoration happens and `LoaderError` is thrown.
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/hygiene.test.ts test/loader.test.ts`
    - _Requirements: 7.1, 7.2, 7.4, 7.5, 7.7_

- [x] 3. Authority and key store
  - [x] 3.1 Invitations: invite, narrow, authorize, serialize, parse
    - `src/authority.ts`: `createAuthority({ now?, limitMicros? })`, the `Authority` interface, `InviteSpec`, `NarrowSpec`, `AuthzRequest`, `AuthorizeResult`, `InvitationError`. Datalog exactly as in the design; values only as parameters of constant code text; request validation (including the `ed25519/` rejection), then `normalizeResource`, then `authorizeWithLimits`; fail-closed error classification copied from `spikes/biscuit/scenario.ts`; `Invitation.blocks`.
    - `test/authority.test.ts` (temp key pair from `createAuthority().biscuit`, fixed `now`): invite and narrow validation (every `InvitationError` code); an example per authorize reason (`ok`, `logic` for wrong tool, wrong prefix, `/case/420/x`, `/case/42/../../hr/x`, expiry, wrong fingerprint, wrong session; `resource_invalid`; `request_invalid` for `ed25519/x`; `error` via `limitMicros: 1`; `token_invalid` for tampered, truncated, and wrong-key text); the parent token stays usable after `narrow`; a block appended with raw `appendBlock` that claims `right("crypt","read_file")` or `prefix("/")` is ignored; later `expiresAt` in `narrow` does not extend; `delegatedTo` changes no verdict.
    - Hostile values (`"`, `)`, `;`, newlines, `//`) in resource, session, and fingerprint never add authority; errors and `detail` never contain the serialized token or private key text.
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/authority.test.ts`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4.1, 4.2, 4.3, 4.5, 4.6, 4.7, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 6.1, 6.2_

  - [x] 3.2 Root-key store
    - `src/keystore.ts`: `KeyStoreError`, `defaultKeyDir`, `loadOrCreateRootKey`, `loadRootPublicKey` per the design (`root.key` and `root.pub`; POSIX modes `0700`/`0600` and the check on load; Windows `icacls` through `execFile` with the user from `whoami`, run before any key file is written; no key text in errors).
    - `test/keystore.test.ts` in `os.tmpdir()` directories removed in `afterEach`: create then reload gives the same public key and `created` false; `corrupt` for both files; `missing` for `root.pub`; `it.skipIf(process.platform === 'win32')` for modes and `perms`; `it.skipIf(process.platform !== 'win32')` for an `icacls` listing that names only the current user; a pure test that `defaultKeyDir()` equals `join(homedir(), '.uninvited')` without touching it.
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/keystore.test.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9_

- [x] 4. Authority package completion
  - [x] 4.1 Package index, build, and child-process stdout test
    - `src/index.ts` (this task owns it): export everything from `normalize`, `biscuit-loader`, `authority`, and `keystore`.
    - `test/stdout-child.test.ts`: `beforeAll` builds with `execSync('pnpm exec tsc -p tsconfig.build.json', { cwd: <package dir>, stdio: 'ignore', env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' } })` (one constant command string, 60 s timeout), then spawns `process.execPath` with `--input-type=module -e` that imports the built `dist/index.js` by `file://` URL, awaits `createAuthority()`, and exits; stdout must be empty and exit code 0.
    - Proof: `pnpm --filter @uninvited/authority build`, then `pnpm --filter @uninvited/authority exec vitest run test/stdout-child.test.ts`
    - _Requirements: 7.6_

  - [x] 4.2 Authority properties: P1, NORM end to end, session, round trip
    - `test/narrowing.property.test.ts`: `P1` per the design (roots and 1 to 4 narrowing specs from a small universe of tools, prefixes, fingerprints, sessions, and expiries; requests from the same universe; every ancestor checked) plus the second assertion that out-of-parent tools or prefixes never turn a DENY into an ALLOW.
    - `test/authority.property.test.ts`: `NORM` end to end (token on a generated prefix, hostile paths, ALLOW exactly when accepted and `startsWith`), `Property 3` (session pairs A and B), `Property 4` (`parse(serialize(token))` gives the same result over generated chains and requests).
    - Proof: `pnpm --filter @uninvited/authority exec vitest run test/narrowing.property.test.ts test/authority.property.test.ts`
    - **Property 1: P1 Narrowing never widens**
    - **Property 2: NORM An accepted path stays inside its prefix**
    - **Property 3: Session binding**
    - **Property 4: Serialization round trip**
    - **Validates: Requirements 3.5, 3.10, 4.4, 4.6, 5.8, 6.5, 1.9**

  - [x] 4.3 Checkpoint: verify and commit the authority package
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - Run `git status --short` and leave `.vscode/` untracked. Stage by explicit path, one `git add` and one `git commit` per step, never `git add -A` or `git add .`. Commit separately: `docs(spec): add authority spec` (`.kiro/specs/authority/`); `chore(authority): scaffold package and gateway wiring` (package scaffolding, gateway `package.json`/`vitest.config.ts`/`tsconfig.json`, `pnpm-lock.yaml`, `tech.md`); `feat(authority): add resource normalization` (with `testing.md`); `feat(authority): add safe Biscuit loader`; `feat(authority): add invitations with invite, narrow, and authorize` (authority, `index.ts`, child-process test, property tests); `feat(authority): add root key store`. Never push.
    - _Requirements: 1.9, 3.10, 4.4, 7.6_

- [x] 5. Gateway types
  - [x] 5.1 Config: `authority` and `resources`, demo mapping
    - `packages/gateway/src/config.ts` (this task owns it): strict zod fields `authority` (`required` | `off`, default `required`) and `resources` (alias must exist in `servers`, tool name charset and length, `{ arg }` strict); `GatewayConfig` gains both; `parseConfig` output includes them.
    - Root `uninvited.config.json`: add `resources` for `crypt.read_file` (`path`), `crypt.list_files` (`prefix`), and `mail.send_export` (`path`); leave `authority` out so the default applies.
    - `test/config-authority.test.ts`: defaults, `off`, a valid mapping, rejections (unknown key, unknown alias, bad `arg`, bad tool name, bad `authority` value); `test/demo-config.test.ts` still passes.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/config-authority.test.ts test/demo-config.test.ts test/config.test.ts`
    - _Requirements: 8.1_

  - [x] 5.2 Reason codes, authority detail, and audit field
    - `src/decision.ts`: add the eight reason codes, `CallContext.fingerprint?`, `CheckResult.authority?`; `decideCall` maps a throwing authority check to `authority_error` (identity still `identity_error`) and copies the first `authority` detail. Replace the "Not wired in this spec" comment on `AuthorityCheck`.
    - `src/audit.ts`: `AuditEvent.authority?` with verdict, reason, and block count. Extend `test/decision.test.ts` and `test/audit.test.ts` (throwing authority gives `authority_error`, both checks must ALLOW, the audit line carries `authority` and no marker string from a token-like input).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/decision.test.ts test/audit.test.ts test/audit.property.test.ts`
    - _Requirements: 8.10, 9.1, 9.2_

- [x] 6. Gateway authority check
  - [x] 6.1 Authority check, setup, and deny-reason tests
    - `src/authority-check.ts`: `createAuthorityCheck`, `denyAllAuthority`, `setupAuthority` per the design (order: mapping, argument, token presence, token parse with last-result cache and 16 KiB cap, `authorize` with `fingerprint`, `session`, `now`; session from `UNINVITED_SESSION` or 16 random bytes; stderr line without secrets; failure to load Biscuit or the public key gives `denyAllAuthority('authority_unavailable')`). Authority is imported only from `@uninvited/authority`.
    - `test/authority-check.test.ts` with a temp key directory and a real `createAuthority()`: one example per reason (`tool_unmapped`, `resource_missing` for absent and non-string, `token_missing`, `token_invalid` for garbage and oversized and wrong key, `resource_invalid`, `authority_denied`, `authority_error`, `authority_unavailable`), ALLOW for a covered call, the session coming from setup and not from `args`, `setupAuthority` returns undefined for `off`, and the missing-`root.pub` path.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/authority-check.test.ts`
    - _Requirements: 6.3, 6.4, 7.7, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8_

- [x] 7. Proxy and serve wiring
  - [x] 7.1 Proxy: fingerprint, default deny, audit, denial text
    - `src/proxy.ts` (this task owns it): pass `fingerprint` in `CallContext`; with `authority: required` and no `opts.authority`, use `denyAllAuthority('authority_unavailable')`; a given check always runs; write the `authority` detail in the DENY and ALLOW call events; add the `token_missing` hint text to `deniedText`.
    - Set `"authority": "off"` in the config text of `test/proxy.test.ts` and `test/deny-paths.test.ts` so their meaning stays the same (do not edit anything else in them; `test/cli-pinning.test.ts` does not use the gateway).
    - New `test/authority-gateway.test.ts` with an in-memory upstream, a real authority, and a temp lock and key directory: both checks required (approved tool with a covering token ALLOW; changed tool with a valid token DENY; approved tool with a narrowed token DENY), no token denies `token_missing` with the hint, `off` is identity only, unmapped tool denied, no check passed with `required` denies `authority_unavailable`, the audit line has `authority` and never contains the token.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/authority-gateway.test.ts test/proxy.test.ts test/deny-paths.test.ts`
    - _Requirements: 8.2, 8.8, 8.9, 9.1, 9.2, 9.3, 9.4_

  - [x] 7.2 Serve wiring, gateway exports, and stdout tests
    - `src/serve.ts`: parse `--key-dir`, call `setupAuthority` after `loadConfig` and before `connect(StdioServerTransport)`, pass `check` to `createGateway`; keep stdout rules. `src/index.ts` (this task owns it): export `authority-check`. Add `test/serve-args.test.ts` for `parseServeArgs` (`--config`, `--key-dir`, missing values, unknown arguments).
    - `test/hygiene.test.ts`: forbid any mention of `@biscuit-auth/biscuit-wasm` in gateway `src/` (static, dynamic, bare), keeping the existing stdout bans.
    - `test/authority-stdout.test.ts` (first Biscuit use in that file): spy on `process.stdout.write`, run `setupAuthority` with a temp key directory, `createGateway` plus `start()` over an in-memory upstream, and one call; zero stdout writes.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hygiene.test.ts test/authority-stdout.test.ts test/serve-args.test.ts`
    - _Requirements: 7.3, 7.4, 7.5, 6.4_

- [x] 8. CLI and P3
  - [x] 8.1 CLI invite, narrow, check, and README
    - `src/cli.ts` (this task owns it): `invite`, `narrow`, `check` with the flags, exit codes, and output rules in the design (header comment documents them; `--expires` parser `^[1-9][0-9]*[smhd]$`; repeatable `--prefix`; `--fingerprint alias__tool=sha256:...`); `CliDeps` gains `keyDir?` and `authority?` for tests; existing commands unchanged.
    - `test/cli-authority.test.ts` with a temp key dir and fixed `now`: `invite` prints exactly the token plus newline and exit 0; `narrow` then `check` gives ALLOW and DENY lines with the right exit codes; `/case/42/../../hr/x` DENY; bad flags and bad token exit 2 with empty stdout; missing `root.pub` for `narrow` and `check` exit 3; `--session` and `--fingerprint` paths; no private key text in any output.
    - README: a "Use with Kiro" addition covering `uninvited invite`, setting `UNINVITED_TOKEN` (and optionally `UNINVITED_SESSION`) in the `mcp.json` `env`, `"authority": "off"` for the identity-only demo, the resource mapping, the argv exposure note, and the `mail__send_export` default-deny demonstration.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/cli-authority.test.ts test/cli.test.ts`
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_

  - [x] 8.2 P3 extended with token changes
    - `test/gateway.property.test.ts` (this task owns it): run with `authority: required`, a real authority, a temp key directory, tools `t1`, `t2`, `t3` mapped to `path`, and a mutable `getToken` holder. Add a `SetToken` command (broad token, or a token narrowed to exclude `t1`) to the existing `List`, `Call`, `Change`, `Approve`. The model forwards exactly when the pin is approved and unchanged and the token allows the tool; a denied call is `isError` and leaves the upstream counter alone.
    - Title starts with `P3:`; no `numRuns`; no spawned process; fresh gateway and temp directories per run, cleaned up.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/gateway.property.test.ts`
    - **Property 5: P3 The gateway forwards only when both checks pass**
    - **Validates: Requirements 8.2, 8.11**

- [ ] 9. Final checkpoint
  - [-] 9.1 Checkpoint: verify, commit, and push
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - Update `.kiro/steering/tech.md`: repository layout (`packages/authority`, gateway `authority-check.ts`), the packages table (authority's Biscuit pin, gateway's workspace dependency), and the "Import paths" and DR-3 consequences to say Biscuit loads only through `biscuit-loader.ts`.
    - Run `git status --short`; leave `.vscode/` untracked; stage by explicit path, one git command per step. Commit separately: `feat(gateway): add authority config, reason codes, and audit field`; `feat(gateway): add authority check and setup`; `feat(gateway): enforce invitations in proxy and serve`; `feat(gateway): add invite, narrow, and check commands` (with `README.md`); `test(gateway): extend P3 with token changes`; `docs(steering): record authority package in tech.md`.
    - Run `git push` (the user approved this; never force-push), then `gh run list -R Prathamesh51-debug/UnInvited --limit 1` and report the CI status.
    - _Requirements: 7.4, 8.2, 8.11, 10.1_

## Notes

- Every task is required; the spec has no optional tasks. Property tests: P1, NORM, Properties 3 and 4, and P3.
- Each task's proof command runs only its own test files, so tasks in the same wave do not collide. `pnpm install` runs only in 1.1, alone in its wave. Single owners: authority `index.ts` is 4.1; gateway `config.ts` is 5.1, `proxy.ts` is 7.1, `index.ts` and `serve.ts` are 7.2, `cli.ts` is 8.1.
- Tests set `"authority": "off"` only where identity behavior is the subject (`proxy`, `deny-paths`); P3 and the authority tests use real tokens.
- The `uninvited_narrow` MCP tool, HTTP sessions, and scenario scripts are later specs; they build on `narrow` and the `session` binding.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "2.2"] },
    { "id": 2, "tasks": ["3.1", "3.2"] },
    { "id": 3, "tasks": ["4.1", "4.2"] },
    { "id": 4, "tasks": ["4.3"] },
    { "id": 5, "tasks": ["5.1", "5.2"] },
    { "id": 6, "tasks": ["6.1"] },
    { "id": 7, "tasks": ["7.1", "7.2"] },
    { "id": 8, "tasks": ["8.1", "8.2"] },
    { "id": 9, "tasks": ["9.1"] }
  ]
}
```
