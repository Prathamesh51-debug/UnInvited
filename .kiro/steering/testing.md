---
inclusion: fileMatch
fileMatchPattern: "**/*.test.ts"
---
# UnInvited: testing

## Running
- `pnpm test` runs every package. `pnpm --filter <pkg> test` runs one, for example `pnpm --filter @uninvited/core test`.
- Every `test` script is `vitest run`. Never use watch mode (bare `vitest` or `vitest watch`), because it never exits.
- If another task may be writing tests in the same package at the same time, run only your own files: `pnpm --filter <pkg> exec vitest run <files>`.

## Files
- Package tests live in `packages/<pkg>/test/**/*.test.ts`. Spike tests sit next to the code (`spikes/biscuit/`, `spikes/mcp/`). A file outside the package's Vitest `include` list never runs.
- Property tests go in `*.property.test.ts` and example tests in `*.test.ts`.
- Import `describe`, `it`, and `expect` from `"vitest"` explicitly, because Vitest globals are off. Import fast-check as `import fc from 'fast-check'`.
- Relative imports use the `.js` suffix in `packages/*` (`../src/index.js`) and the `.ts` suffix in `spikes/` (`./scenario.ts`).

## fast-check
- Write each property as `fc.assert(fc.property(...))` inside `it()`. For async code, use `await fc.assert(fc.asyncProperty(...))`.
- Never pass `numRuns` in a test. Each package's `test/setup/fast-check.ts`, listed in `setupFiles`, reads `FC_NUM_RUNS` and applies it with `fc.configureGlobal`.
- `FC_NUM_RUNS` unset or empty means 100 runs, and CI sets 200. Only positive integers are accepted (`^[1-9][0-9]*$`, at most `Number.MAX_SAFE_INTEGER`). Any other value makes the setup file throw, so the test run fails on purpose instead of silently falling back to 100 after a typo such as `1O00`.
- More runs in PowerShell: `$env:FC_NUM_RUNS = '1000'; pnpm --filter @uninvited/core test; Remove-Item Env:FC_NUM_RUNS`.
- A failure prints the counterexample with a `seed` and a `path`. Reproduce it with `fc.assert(prop, { seed, path })` using the printed values, then remove them before committing so the property keeps exploring new inputs.

## Property IDs
| ID | Name | What it checks |
|---|---|---|
| P1 | narrowing | An attenuated invitation never allows more than its parent: for any random narrowing chain and any request, if the child allows the request, the parent allows it. |
| P2 | fingerprint | Canonicalizing with RFC 8785 gives the same result when keys are reordered, and any change to a security-relevant field changes the hash. |
| P3 | gateway model test | Over random sequences of list, call, tool-change, and approve events, nothing is forwarded unless both checks (pinned fingerprint and invitation) pass. |
| NORM | normalization | A normalized path never escapes its allowed prefix. This is red-team item S1, covered in Task 6. |

P3 runs in-process: every MCP connection in it uses the SDK's `InMemoryTransport` (import path in DR-2 in `tech.md`), never stdio or a child process. It uses fast-check model-based commands (`fc.commands` with `fc.asyncModelRun`).

## Tags
- A property test's title starts with its ID: one of the IDs above (`it('P1: ...')`), or `Property <n>` for a property that only its spec defines (`it('Property 1: ...')`).
- A property from a spec's `design.md` also carries the comment `// Feature: <spec>, Property <n>: <title>` above the test.

## Generators
- NORM exists (`normalizeResource` in `@uninvited/authority`), so tests that send paths through it may generate hostile segments: `..`, `.`, empty, `%2F`, `%2f`, `%5C`, `%252F`, `%2e%2e`, `\`, NUL, control characters, and dot-and-space segments. Add near-miss prefixes such as `/case/42` against `/case/420/`.
- Tests that bypass the normalizer keep the old rule: generated path segments never contain `/`, `\`, or `%` and never equal `..`. Biscuit's `starts_with` compares raw strings, so `/case/42/../../hr/x` passes a `/case/42/` check, and `\` or `%2F` can hide a separator.
- Segments matching `^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$` (Safe_Segment in the project-foundation spec) meet this rule and also exclude `.`. `fc.stringMatching` generates them.

## Shared setup
- `packages/test-setup` (`@uninvited/test-setup`, private) holds `src/fast-check.ts` and its test `test/num-runs.test.ts`. Core, gateway, and spikes list the file in `setupFiles` by relative path (`../test-setup/src/fast-check.ts`; `../packages/test-setup/src/fast-check.ts` for spikes). There are no copies; change the one file.
