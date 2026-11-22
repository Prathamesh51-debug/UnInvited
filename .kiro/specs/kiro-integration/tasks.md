# Implementation Plan: kiro-integration

## Overview

Add `uninvited init`, the write-guard hook, the Power, and the docs for the Kiro demo. About 5 hours. Run `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'` first. Follow `testing.md` (explicit vitest imports, `.js` suffixes, no `numRuns`, tag `Property n` plus the `// Feature: kiro-integration, Property n: <title>` comment). Do not write journal entries (a hook does). Never write `.kiro/settings/`. Tests never touch `~/.uninvited`; use temp directories. Agents run each git command as its own step. No new dependencies.

## Tasks

- [x] 1. `uninvited init`
  - [x] 1.1 Implement `init.ts` and wire it into `cli.ts`
    - `packages/gateway/src/init.ts`: `starterConfigText`, `mcpEntry`, `runInit` per the design (exclusive `wx` write, `--config`, `--force`, strict flag parsing, entry on stdout, text on stderr, placeholder token, absolute forward-slash config path). In `cli.ts` dispatch `init` before the fingerprint fallback, add it to the header comment and usage. `bin/uninvited.mjs` needs no change (confirm). Check that `.uninvited/` is in `.gitignore`; add it if missing.
    - Proof: `pnpm --filter @uninvited/gateway typecheck`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8_

  - [x] 1.2 Tests for `init`
    - `test/init.test.ts`: fresh write, exit codes, stdout is JSON only, stderr names `--force`, bad flags write nothing, no `.kiro/settings` created, no key file created (temp cwd).
    - `test/init.property.test.ts`: Property 4 (existing content unchanged without `--force`, replaced with it) and Property 5 (starter parses, entry shape, no key or token markers).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/init.test.ts test/init.property.test.ts`
    - **Property 4: `init` never overwrites without `--force`**
    - **Property 5: Starter output is valid and secret-free**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8**

- [x] 2. Write guard hook
  - [x] 2.1 Guard library
    - `scripts/hooks/guard-write-lib.mjs` and `guard-write-lib.d.mts`: `toResource`, `extractPath`, `decide` per the design. Node built-ins only; no `path.resolve` on the raw path.
    - Proof: `pnpm --filter @uninvited/gateway typecheck` (after 2.3 adds the import)
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

  - [x] 2.2 Launcher and hook file
    - `scripts/hooks/guard-write.mjs` per the design (stdin with 5 s limit, `mcp_` exemption, token from env or `.uninvited/write-token`, `spawnSync` with `shell: false` and `'ignore'` stdin, exit 0 or 2, repo root from `import.meta.url`).
    - `.kiro/hooks/uninvited-write-guard.json` exactly as in the design (`enabled: false`).
    - Proof: `node scripts/hooks/guard-write.mjs < NUL; $LASTEXITCODE` prints a block reason and gives 2
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 3.1, 3.2, 3.3, 3.4_

  - [x] 2.3 Tests for the guard
    - `test/write-guard.test.ts`: examples for `toResource` (Windows and POSIX, case-insensitive drive, outside path), `decide` for each block case in Requirement 1.5, hook JSON fields and matcher not matching `shell`/`execute_bash`, launcher source scan (no `bash`, `shell: false`, `'ignore'`, only `node:` imports), and one run of the real script with `spawnSync` that is skipped when `packages/gateway/dist` is absent.
    - `test/write-guard.property.test.ts`: Properties 1 to 3. Create the authority with `createAuthority()` and a temp key pair, mint and narrow invitations, and pass `runCheck` as a function that calls `authority.authorize` (no build needed). Use the hostile segments from `testing.md`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/write-guard.test.ts test/write-guard.property.test.ts`
    - **Property 1: Hook decision equals authority decision**
    - **Property 2: Rejected or out-of-prefix paths are always blocked**
    - **Property 3: Paths outside the workspace never produce a resource**
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.5, 2.6, 2.7, 3.1, 3.4**

- [x] 3. Kiro Power
  - [x] 3.1 Power files and tests
    - `power/plugin.json`, `power/mcp.json`, `power/skills/uninvited-setup/SKILL.md` per the design and Requirement 5. The skill says the write hook is separate, guards `write` only, and that the user pastes MCP entries by hand.
    - `packages/gateway/test/power.test.ts`: parse both JSON files and check the fields in Requirement 5, SKILL.md frontmatter, and that no file contains a token marker, `ed25519-private/`, or `C:\Users`.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/power.test.ts`
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 4. Docs
  - [x] 4.1 README, demo guide, and steering
    - README "Use with Kiro": the flow in Requirement 7.1 with exact PowerShell commands, plus `init` and a short "Write hook" subsection (enable it, mint `kiro__write` token, save to `.uninvited/write-token`, guards `write` only).
    - `docs/kiro-demo.md`: demo steps (changeling swap, denied `mail__send_export`, a traversal write blocked) and the Checklist with expected results, including the unverified items from the design (write tool name and path field, `${VAR}` in `args`, Power import and server name prefix, hook block shows stderr to the agent).
    - `.kiro/steering/tech.md`: layout entries (`power/`, `scripts/hooks/guard-write*.mjs`, `init.ts`), the `init` command, the verified hook facts with sources.
    - `test/docs.test.ts`: README and `docs/kiro-demo.md` contain the required commands (`init`, `approve crypt`, `invite --tools crypt__read_file --prefix /case/42/ --expires 1d`, `UNINVITED_TOKEN`) and the words "write" and "not shell".
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/docs.test.ts`
    - _Requirements: 4.1, 4.2, 7.1, 7.2, 7.3, 7.4_

- [x] 5. Checkpoint
  - Run `pnpm -r typecheck` and `pnpm test`, then commit each finished piece separately by explicit path (`feat(gateway): add init command`, `feat(kiro): add write guard hook`, `feat(kiro): add power`, `docs: kiro demo flow`). Ask the user if questions arise.

## Notes

- Tests are required, not optional, to match the project's earlier specs.
- The Kiro IDE steps cannot be automated; they are in the Checklist.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1"] },
    { "id": 1, "tasks": ["1.2", "2.2"] },
    { "id": 2, "tasks": ["2.3"] },
    { "id": 3, "tasks": ["4.1"] }
  ]
}
```
