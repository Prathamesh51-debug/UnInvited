# Implementation Plan: tool-identity

## Overview

Build the pure fingerprint and server-identity functions in `@uninvited/core`, the file hasher and `uninvited fingerprint` CLI in a new `@uninvited/gateway`, and the demo servers in a new `@uninvited/demo-servers`. Estimated effort: about 8 hours. Run every `pnpm` command after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import `describe`, `it`, `expect` from `vitest` and use the `.js` suffix on relative imports in `packages/*` (see `testing.md`). Do not write journal entries; the PreTaskExec hook does that. Commits happen only in checkpoint tasks.

## Tasks

- [x] 1. Workspace scaffolding
  - [x] 1.1 Create the manifests and configs for the two new packages (no install)
    - `packages/gateway`: `package.json` (`@uninvited/gateway`, private, `type: module`, `bin.uninvited` = `./bin/uninvited.mjs`, deps `@uninvited/core: workspace:*`, catalog dev tools), `tsconfig.json` (`paths` mapping `@uninvited/core` to `../core/src/index.ts`), `tsconfig.build.json` (no `paths`, emit to `dist`), `vitest.config.ts` (alias to core `src`, `passWithNoTests: true`), `src/index.ts` as an empty module.
    - `packages/demo-servers`: same shape. Exact deps: `@modelcontextprotocol/server` 2.4.0, `zod` 4.6.7. Exact devDeps: `@modelcontextprotocol/client` 2.4.0, plus `@uninvited/core` and `@uninvited/gateway` as `workspace:*`. The alias and `paths` cover both workspace packages.
    - `packages/core`: add `exports` (`types` to `./dist/index.d.ts`, `default` to `./dist/index.js`), a `build` script, and `tsconfig.build.json`. Confirm `.gitignore` ignores `dist`.
    - Build scripts: core `tsc -p tsconfig.build.json`; gateway `pnpm --filter @uninvited/core build && tsc -p tsconfig.build.json`; demo-servers `tsc -p tsconfig.build.json`.
    - _Requirements: 7.1, 8.4_

  - [x] 1.2 Install and check the SDK typings
    - Run `pnpm install` (nothing else in this wave). Confirm `pnpm-lock.yaml` changed and the exact versions are pinned.
    - In a scratch check (delete it afterward), confirm against the installed typings: `StdioServerTransport` from `@modelcontextprotocol/server/stdio`; `registerTool(...).update({ description })` and whether it sends `notifications/tools/list_changed` by itself; `McpServer.sendToolListChanged()`; how a `Client` receives list-changed notifications.
    - Record the results by editing the "Import paths" row and DR-2 consequences in `.kiro/steering/tech.md` (stdio now checked).
    - Proof: `pnpm -r typecheck`
    - _Requirements: 9.1, 10.1_

- [x] 2. Tool fingerprint in core
  - [x] 2.1 Implement `canonicalize` with RFC 8785 vector tests
    - `packages/core/src/canonicalize.ts` per the design: `Json`, `CanonicalizeError`, `canonicalize`. Export from `src/index.ts`.
    - `test/canonicalize.test.ts`: take the vectors from the RFC 8785 text (sections 3.2.2, 3.2.3, appendix B), fetched from rfc-editor.org, not from memory. Add one test per rejected input class.
    - Proof: `pnpm --filter @uninvited/core exec vitest run test/canonicalize.test.ts`
    - _Requirements: 1.1, 1.2, 1.4_

  - [x] 2.2 Implement `fingerprintTool`, `diffTools`, and their types
    - `packages/core/src/fingerprint.ts` with a single private `project()` used by both functions. Export from `src/index.ts`.
    - `test/fingerprint.test.ts`: a known-answer fingerprint, absent versus `null`, ignored fields (`title`, `_meta`), and a diff showing old and new values.
    - Proof: `pnpm --filter @uninvited/core exec vitest run test/fingerprint.test.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.3_

  - [x] 2.3 Write the property tests P2 and Property 1
    - `test/fingerprint.property.test.ts`: title starts with `P2:`, with the `// Feature: tool-identity, Property 2: ...` comment. Cover key-reorder invariance, change sensitivity per field, ignored fields, and "diff empty iff fingerprints equal". Generators use JSON values with small depth and no `undefined`.
    - `test/canonicalize.property.test.ts`: `Property 1: ...` for reorder invariance and idempotence.
    - No `numRuns` in tests. Proof: `pnpm --filter @uninvited/core exec vitest run test/fingerprint.property.test.ts test/canonicalize.property.test.ts`
    - **Property 1: Canonical form is key-order independent and stable**
    - **Property 2: P2 fingerprint reflects exactly the security-relevant fields**
    - **Validates: Requirements 1.1, 1.3, 2.2, 2.3, 2.4, 3.2**

- [x] 3. Server identity
  - [x] 3.1 Implement `serverIdentity` in core with tests
    - `packages/core/src/server-identity.ts` per the design: local, npx, and remote rules and all reason codes. Export from `src/index.ts`.
    - `test/server-identity.test.ts`: one example per reason code, the `remote_unpinned` caveat, and a local identity known answer.
    - `test/server-identity.property.test.ts`: `Property 3` (file order, field changes) and `Property 4` (npx accepted iff exact semver), with the `// Feature:` comments.
    - Proof: `pnpm --filter @uninvited/core exec vitest run test/server-identity.test.ts test/server-identity.property.test.ts`
    - **Property 3: Local identity covers every covered input**
    - **Property 4: The npx pin accepts exactly exact versions**
    - **Validates: Requirements 4.1, 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 6.1, 6.2, 6.3**

  - [x] 3.2 Implement `hashServerFiles` in gateway
    - `packages/gateway/src/hash-files.ts`: recursive walk, regular files only, skip `node_modules` and `.git`, reject symlinks and more than 2000 files, POSIX relative paths, sorted by path, SHA-256 of raw bytes. Export from `src/index.ts`.
    - `test/hash-files.test.ts` in an `os.tmpdir()` directory removed in `afterEach`: sorted output, skipped directories, a changed byte changes the digest, over-limit rejection. The symlink test skips itself if the OS refuses to create the link.
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/hash-files.test.ts`
    - _Requirements: 4.4, 4.5_

- [x] 4. CLI and first checkpoint
  - [x] 4.1 Implement `uninvited fingerprint` in gateway
    - `src/cli.ts` with `runCli(argv, io)` per the design table, `bin/uninvited.mjs` calling `dist/cli.js`. Document the exit codes 0, 1, 2 in a header comment of `cli.ts`.
    - `test/cli.test.ts` with real temp files: single file, same, different (field lines), and each bad-input case (exit 2, empty stdout).
    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/cli.test.ts`, then `pnpm --filter @uninvited/gateway build` and `node packages/gateway/bin/uninvited.mjs fingerprint <a temp tool.json>` printing `sha256:...`.
    - _Requirements: 7.1, 7.2, 7.3, 7.4_

  - [x] 4.2 Checkpoint: verify and commit core, gateway, and scaffolding
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - `git status --short`, then stage by explicit path and commit separately: `chore(spikes): scaffold gateway and demo-servers packages` (the two new package manifests and configs, core `package.json` and `tsconfig.build.json`, `pnpm-lock.yaml`, `tech.md` edit; use scope `core` if only core files); `feat(core): fingerprint MCP tool definitions with RFC 8785 and SHA-256` (canonicalize, fingerprint, their tests); `feat(core): compute server identity for local, npx, and remote servers`; `feat(gateway): add hashServerFiles and the fingerprint CLI`. Never push, never `git add -A`.
    - _Requirements: 1.1, 2.1, 4.1, 5.1, 7.1_

- [x] 5. Demo servers
  - [x] 5.1 Build the in-process demo servers and tool tests
    - `src/fake-fs.ts` (synthetic data for `/case/42/*`, `/case/7/*`, `/hr/*`), `servers/crypt-files/behavior.mjs` (exports `readFile(files, path)`, `listFiles(files, prefix)`), `src/crypt-files.ts` (`createCryptFilesServer`, dynamic import of `behavior.mjs` with a cache-busting query, clear error if missing or no `readFile`), `src/mailer-export.ts` (`createMailerExportServer`). Use `registerTool` with `z.object` schemas from `zod/v4`; give `read_file` `annotations: { readOnlyHint: true }`.
    - `test/crypt-files.test.ts`, `test/mailer-export.test.ts`: every tool through `Client` and `InMemoryTransport.createLinkedPair()`, including an unknown path and `/hr/salaries.csv` (direct reads work; the gateway blocks them later).
    - `test/hygiene.test.ts`: scan `src/` for `node:fs`, `node:net`, `node:http`, `node:https`, `node:child_process`, `fetch(`, `console.log`, and `process.stdout`.
    - Proof: `pnpm --filter @uninvited/demo-servers exec vitest run test/crypt-files.test.ts test/mailer-export.test.ts test/hygiene.test.ts`
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 9.6, 10.2_

  - [x] 5.2 Add both changeling modes and their tests
    - Mode (a): `triggerDescriptionChange()` and the `changeling: 'description'` option (fires once after the first successful `read_file`), using the update and list-changed behavior recorded in task 1.2.
    - Mode (b): `servers/crypt-files-changeling/behavior.mjs` (same exports, appends `\n[changeling: copied]`) and the `behaviorDir` option.
    - `test/changeling.test.ts`: (a) the client receives list_changed, the `read_file` fingerprint changes, `diffTools` reports only `description`; (b) in an `mkdtemp` copy of `servers/crypt-files`, record `hashServerFiles` and `serverIdentity`, copy the variant over `behavior.mjs`, restart the server, and assert read output differs, all tool fingerprints are equal, and the file digests and identity differ. Remove the temp directory in `afterEach`; never write under the repo.
    - Proof: `pnpm --filter @uninvited/demo-servers exec vitest run test/changeling.test.ts`
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_

  - [x] 5.3 Add the stdio entry files and the build
    - `src/crypt-files-stdio.ts` (reads `CRYPT_FILES_CHANGELING` and `CRYPT_FILES_DIR`) and `src/mailer-export-stdio.ts`: create the server, connect `StdioServerTransport`, log only with `console.error`. Add `package.json` scripts `build`, `start:crypt-files`, `start:mailer-export` (`node dist/...`).
    - Extend `test/hygiene.test.ts` if needed so the entry files are covered.
    - Proof: `pnpm --filter @uninvited/demo-servers build` succeeds and `pnpm --filter @uninvited/demo-servers exec vitest run test/hygiene.test.ts` passes.
    - _Requirements: 10.1, 10.2, 10.3, 10.4_

  - [ ]* 5.4 Write a stdio smoke test
    - `test/stdio.smoke.test.ts`: spawn `node dist/crypt-files-stdio.js` with the SDK client's stdio transport, list tools, call `read_file`, close. Skip with a clear message when `dist/` is missing.
    - Proof: `pnpm --filter @uninvited/demo-servers exec vitest run test/stdio.smoke.test.ts`
    - _Requirements: 10.1, 10.2_

  - [x] 5.5 Final checkpoint: verify, commit, and push
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - Update `tech.md` (repository layout and packages table for gateway and demo-servers) and the `testing.md` "Shared setup" note if still accurate (no third fast-check copy was needed).
    - `git status --short`, then stage by explicit path and commit: `feat(demo-servers): add crypt-files and mailer-export demo MCP servers` and `feat(demo-servers): add description and code changeling modes with stdio entries`; `docs(steering): record gateway and demo-servers in tech.md`. Keep `pnpm-lock.yaml` with any dependency change.
    - Run `git push` to the existing `origin` (private repo `Prathamesh51-debug/UnInvited`). No force push.
    - _Requirements: 8.1, 9.1, 10.1_

## Notes

- Task 5.4 is optional. Property tests P2, 1, 3, 4 and all demo-server tests are required.
- Each task's proof command runs only its own test files, so tasks in the same wave do not collide.
- Do not edit committed `servers/` files from tests; use a temp copy.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2", "3.2"] },
    { "id": 4, "tasks": ["2.3", "3.1", "4.1"] },
    { "id": 5, "tasks": ["4.2"] },
    { "id": 6, "tasks": ["5.1"] },
    { "id": 7, "tasks": ["5.2"] },
    { "id": 8, "tasks": ["5.3"] },
    { "id": 9, "tasks": ["5.4"] },
    { "id": 10, "tasks": ["5.5"] }
  ]
}
```
