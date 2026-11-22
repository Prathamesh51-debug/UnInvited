# Design Document: hardening

## Overview

Roadmap Task 13 adds five small things, none needing an account: an honest limitations section in the README, a history-wide secret scan in CI, a smoke test script run every 30 minutes against the live Render URL, a recorded dependency audit with optional action pinning, and a feature freeze note. No product code changes. Code is TypeScript 7 / Node 24 ESM for tests and Node-built-ins-only `.mjs` for `scripts/`.

Assumptions (no questions were asked):
- The live URL is `https://uninvited.onrender.com` (from `docs/deploy.md`). The scenario list has 5 entries (README).
- The Render service sets `ALLOWED_HOSTS=uninvited.onrender.com`, so the smoke script's requests carry the right `Host` and `Origin`.
- The repo will be public with history on GitHub. Scheduled workflows run only from the default branch, and GitHub pauses them after 60 days without repository activity, which is fine for the submission window.
- Sandboxes the smoke test creates expire through `SANDBOX_TTL_MS`; the script does not delete them.
- `pnpm audit --prod` and `gh api` may fail offline or without a login. Both are handled as "record the result and continue".

## Architecture

```mermaid
graph TD
    CI[ci.yml: secrets job] --> SCAN[scripts/scan-secrets.mjs]
    SCAN --> LIB[scripts/secret-scan-lib.mjs: scanLine, isAllowed]
    SCAN --> GIT[git log -p --all]
    ALLOW[scripts/secret-scan-allow.json] --> LIB
    MON[smoke.yml: cron + dispatch] --> SM[scripts/smoke.mjs]
    SM --> SL[scripts/smoke-lib.mjs: runSmoke]
    SL --> LIVE[uninvited.onrender.com]
    T1[gateway test: secret-scan] --> LIB
    T2[dashboard-server test: smoke] --> SL
    T2 --> APP[createApp via startHarness]
```

## Decision: secret scanner

| Option | Pro | Con |
|---|---|---|
| gitleaks release binary with checksum | Mature rules | Default rules do not know `ed25519-private/`; needs a pinned version and SHA-256 to maintain; cannot be unit-tested offline here |
| Node script, built-ins only | Rules match this project's secrets (invitation tokens, root key format); runs on Windows and Linux; has a property test; no download | Fewer generic rules |

Choice: the Node script. The project's real secrets are Biscuit private keys (`ed25519-private/<hex>`), invitation tokens, PEM keys and `.env` files, and a purpose-built scanner covers those and can be tested.

### Rules

| Id | Matches | Applies to |
|---|---|---|
| `private-key-prefix` | `ed25519-private/` followed by 8 or more hex characters | added lines |
| `pem-marker` | `-----BEGIN` | added lines |
| `long-token` | a run of 120 or more characters from `[A-Za-z0-9_\-+/=]` | added lines |
| `env-file` | path whose basename is `.env` or starts with `.env.`, except `.env.example` | every path ever added in history |
| `key-file` | path ending `.key` or `.pem` | every path ever added in history |

A bare `ed25519-private/` with fewer than 8 hex characters is documentation text and is not flagged, so steering files and specs that name the prefix pass without a path allowlist entry. The 120-character threshold sits above `sha512-` integrity hashes (about 95 characters) in `pnpm-lock.yaml`; a Biscuit token with one block is longer than 200.

### Allowlist

`scripts/secret-scan-allow.json` holds `{ "paths": [glob...], "strings": [exact substring...] }`. Paths are matched with a small built-in matcher (`*` within a segment, `**` across segments). Every entry has a `reason` field. Initial entries are decided by running the scanner on the repo in task 2.2, and only the minimum is added: the scanner's own test files and `pnpm-lock.yaml` if needed. Fixtures that use real-looking tokens in tests are allowlisted by exact string, not by directory, so a new secret in `test/` is still flagged. The scanner never prints the matched value, only `path`, `commit` (short), `line` number and rule id, so the CI log does not leak what it finds.

### CLI behaviour

`node scripts/scan-secrets.mjs [--repo <dir>]` runs `git log --all --no-color -p --format=commit:%H` through `spawn` (no shell, stdin ignored), reads stdout as a stream, tracks the current commit and file from `commit:` and `+++ b/<path>` lines, and calls `scanLine` on added lines (`+` but not `+++`). A separate `git log --all --diff-filter=A --name-only` pass feeds path rules. Exit 0 with no findings, 1 with findings or a git failure, 2 on bad usage. Binary files appear as `Binary files differ` and are skipped.

## Components and Interfaces

```ts
// scripts/secret-scan-lib.mjs (with a .d.mts file, like guard-write-lib)
export interface Allowlist { paths: string[]; strings: string[] }
export interface Finding { rule: string; path: string; line: number }
export function scanLine(line: string, path: string, lineNo: number, allow: Allowlist): Finding[]
export function scanPath(path: string, allow: Allowlist): Finding[]
export function isAllowedPath(path: string, allow: Allowlist): boolean
```

```ts
// scripts/smoke-lib.mjs
export interface SmokeOptions { timeoutMs?: number; fetchImpl?: typeof fetch }
export interface CheckResult { name: string; ok: boolean; detail: string }
export function runSmoke(baseUrl: string, opts?: SmokeOptions): Promise<CheckResult[]>
```

`scripts/smoke.mjs <url>` prints one `PASS name` or `FAIL name: detail` line per check and exits 0 only if all pass, 1 otherwise, 2 for a missing or non-http(s) URL.

### Smoke checks (in order, each with `AbortSignal.timeout(timeoutMs)`, default 15000 ms; the first request gets 60000 ms for a cold Render start)

1. `healthz`: `GET /healthz` returns 200.
2. `root`: `GET /` returns 200 with `content-security-policy` and `x-content-type-options: nosniff`.
3. `scenarios`: `GET /api/scenarios` returns a JSON array of length 5 whose items include `path-traversal`.
4. `run`: `POST /api/sandbox` returns 201 with an `id`; `POST /api/sandbox/<id>/scenario/path-traversal` returns 200 and a trace whose `steps` include one with `verdict === 'DENY'`.

Requests carry `Origin: <base origin>`. A thrown error (timeout, DNS, bad JSON) becomes a failed check, never an uncaught exception. Checks after a failed `scenarios` still run where they do not depend on it; `run` is skipped with a failure when no sandbox id was obtained.

### Workflows

- `ci.yml` gains job `secrets`: `ubuntu-latest`, `timeout-minutes: 15`, steps `actions/checkout@v7` with `fetch-depth: 0`, `actions/setup-node@v7` with `node-version-file: .nvmrc`, then `node scripts/scan-secrets.mjs`. The file's top-level `permissions: contents: read` already applies and is kept.
- `.github/workflows/smoke.yml`: `on: schedule: - cron: "*/30 * * * *"` plus `workflow_dispatch`; `permissions: contents: read`; one job, `timeout-minutes: 5`; checkout, setup-node, `node scripts/smoke.mjs https://uninvited.onrender.com`. GitHub may delay scheduled runs, so "every 30 minutes" is a target. A failed run emails the repo owner by default, which serves as the alert.

### Dependency hygiene

- Task records `pnpm audit --prod` output summary (date, counts by severity, or the failure text) in `docs/freeze.md`.
- SHA pinning: for `actions/checkout`, `pnpm/action-setup`, `actions/setup-node`, resolve each tag with `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` (if `object.type` is `tag`, follow `object.url` to the commit). Replace `uses: x@v7` with `uses: x@<40-hex> # v7.0.1`. If `gh` is missing, not logged in, or any lookup fails, change nothing and record "skipped: <reason>" in `docs/freeze.md`. The new `smoke.yml` and `secrets` job use the same pins as the file they sit beside.

### Feature freeze

`docs/freeze.md` lists frozen areas (gateway, authority, scenarios, dashboard, dashboard-server, steering invariants, Dockerfile behavior) and the rule: from the date it is written, only bug fixes, documentation and submission artifacts are allowed. `product.md` and `tech.md` get edits only for facts that change (the repo layout gains `scripts/` entries and the CI section gains two jobs/workflows).

## Data Models

- Allowlist JSON: `{ "paths": string[], "strings": string[], "reasons": Record<string,string> }`. Validation: both arrays required; each entry non-empty; unknown keys rejected by the CLI with exit 2.
- Smoke result: `CheckResult[]`; the CLI's exit code is `results.every(r => r.ok) ? 0 : 1`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Marker detection

For any prefix and suffix strings and any marker (`-----BEGIN`, or `ed25519-private/` followed by 8 or more hex characters), the line `prefix + marker + suffix` scanned at a non-allowlisted path yields at least one finding.

**Validates: Requirements 2.1, 2.2**

### Property 2: Long token detection

For any string of 120 or more characters drawn from the token alphabet, embedded in a line at a non-allowlisted path, `scanLine` reports `long-token`; for any such string shorter than 120 characters surrounded by non-alphabet characters, it reports none.

**Validates: Requirements 2.3**

### Property 3: Allowlist soundness

For any path matched by an allowlist path entry and any line, `scanLine` returns no findings. For any allowlisted exact fixture string embedded in a line with non-marker surroundings, `scanLine` returns no findings at any path, while the same line plus a real marker elsewhere in it is still flagged.

**Validates: Requirements 2.5, 2.6**

### Property 4: Env and key file paths

For any directory path and any basename of the form `.env`, `.env.<suffix>` (suffix not `example`), `<name>.key` or `<name>.pem`, `scanPath` reports a finding; for any basename not of those forms, it reports none.

**Validates: Requirements 2.4**

### Property 5: Output never contains the secret

For any finding produced from a line containing a generated secret value, the formatted finding line does not contain that value.

**Validates: Requirements 2.7**

### Property 6: Smoke verdict follows the traces

For any scenario list and any trace returned by a stub server, `runSmoke` passes the `scenarios` check if and only if the list has exactly 5 names including `path-traversal`, and passes the `run` check if and only if at least one trace step has `verdict` `DENY`.

**Validates: Requirements 3.3, 3.4**

## Error Handling

- Git missing or `git log` non-zero: scanner prints the git stderr, exits 1.
- Smoke timeout or network error: that check fails with the error name; the script continues and exits 1.
- Render cold start: first request has the longer timeout; later ones use the default.
- `pnpm audit` registry error: record the error text, not a pass.

## Testing Strategy

- Property tests (fast-check, no `numRuns`): Properties 1 to 6 in `packages/gateway/test/secret-scan.property.test.ts` and `apps/dashboard-server/test/smoke.property.test.ts`. They import the `.mjs` libs by relative path, as `write-guard.test.ts` does, and need a `.d.mts` file for typecheck.
- Unit tests: `packages/gateway/test/secret-scan.test.ts` builds a throwaway git repo in `os.tmpdir()` with a commit that adds a secret and a later commit that removes it, and checks the CLI exits 1 (history is scanned), then 0 on a clean repo, and 0 for an allowlisted fixture. A repo-level test runs the scanner on the real repository and expects exit 0 (skipped with a clear message when `.git` is absent, such as in the Docker build context).
- Smoke: `apps/dashboard-server/test/smoke.test.ts` starts `startHarness` (a stub runner returns a trace with one `DENY` step) and runs `runSmoke` against it expecting four passes; further cases use `node:http` stub servers that return 500, drop the CSP header, return 4 scenarios, never answer (timeout 200 ms) and check the failure names. A CLI test checks exit codes 0, 1 and 2.
- Workflow files: a text test asserts `ci.yml` and `smoke.yml` keep `permissions: contents: read`, `timeout-minutes: 15` (or less) and `fetch-depth: 0` on the secrets job, and that `smoke.yml` has `*/30 * * * *` and `workflow_dispatch`.

## Security Considerations

- The scanner reads history through `spawn` with a constant argument list, no shell and no interpolated input (tech.md Windows rules).
- The scan reports locations only, so CI logs stay clean (invariant 5).
- The smoke script sends no credentials and only touches public endpoints and a disposable sandbox. Checking `Origin` and `Host` handling stays the server's job (invariant 8).
- README limitations are written to match `product.md` non-goals and `security-invariants.md` item 9; the argv/env exposure matches the existing README sentence on tokens in the process list.

## Dependencies

No new packages. Uses `node:child_process`, `node:fs`, `node:http`, `node:url`, global `fetch`, `AbortSignal.timeout`. Existing dev dependencies Vitest and fast-check are used for tests.
