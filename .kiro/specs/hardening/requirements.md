# Requirements Document

## Introduction

Roadmap Task 13 hardens UnInvited before submission without changing product behavior: honest README limitations, a history-wide secret scan in CI, a smoke test of the live deployment run every 30 minutes, a recorded dependency audit with optional action pinning, and a feature freeze note. No user accounts or new dependencies are needed.

## Glossary

- **README**: `README.md` at the repo root.
- **Live_URL**: `https://uninvited.onrender.com`.
- **Secret_Scanner**: `scripts/scan-secrets.mjs` and its library `scripts/secret-scan-lib.mjs`.
- **Allowlist**: `scripts/secret-scan-allow.json`, the deliberate exceptions to the Secret_Scanner rules.
- **Finding**: one Secret_Scanner result with a rule id, a path and a line number.
- **Smoke_Script**: `scripts/smoke.mjs <url>` and its library `scripts/smoke-lib.mjs`.
- **Smoke_Workflow**: `.github/workflows/smoke.yml`.
- **CI_Workflow**: `.github/workflows/ci.yml`.
- **Freeze_Doc**: `docs/freeze.md`.
- **Dashboard_Server**: the HTTP server in `apps/dashboard-server`.

## Requirements

### Requirement 1: README limitations and live URL

**User Story:** As a judge reading the README, I want the live URL and an honest list of limits, so that I know what UnInvited does not protect.

#### Acceptance Criteria

1. THE README SHALL show the Live_URL as a link within the first ten lines.
2. THE README SHALL contain a section titled "Non-goals and limitations".
3. THE "Non-goals and limitations" section SHALL state that UnInvited has no information-flow control, so an allowed read can still leak data through the agent.
4. THE "Non-goals and limitations" section SHALL state that remote code fetched at runtime is not pinned, so a server can change behavior without changing its tool definition.
5. THE "Non-goals and limitations" section SHALL state that `shell` is not protected, because the write hook guards `write` only.
6. THE "Non-goals and limitations" section SHALL state that the invitation token is visible in argv and the environment to the local process owner.
7. THE "Non-goals and limitations" section SHALL state that the dashboard runs scripted agents in a sandbox and not real agents.
8. THE "Non-goals and limitations" section SHALL agree with the non-goals in `product.md` and with security invariant 9.

### Requirement 2: Secret scanning in history

**User Story:** As the maintainer of a public repo, I want every commit scanned for secrets, so that a leaked key is caught before submission.

#### Acceptance Criteria

1. WHEN a line added in any commit on any ref contains `-----BEGIN`, THE Secret_Scanner SHALL report a Finding with rule `pem-marker`.
2. WHEN a line added in any commit contains `ed25519-private/` followed by at least 8 hexadecimal characters, THE Secret_Scanner SHALL report a Finding with rule `private-key-prefix`.
3. WHEN a line added in any commit contains a run of at least 120 characters from `[A-Za-z0-9_\-+/=]`, THE Secret_Scanner SHALL report a Finding with rule `long-token`.
4. WHEN a file whose basename is `.env`, starts with `.env.` (other than `.env.example`), or ends in `.key` or `.pem` was added in any commit, THE Secret_Scanner SHALL report a Finding with rule `env-file` or `key-file`.
5. WHEN the path of a line is matched by an Allowlist path entry, THE Secret_Scanner SHALL report no Finding for that line.
6. WHEN a line contains an Allowlist exact string and no other rule match, THE Secret_Scanner SHALL report no Finding for that line.
7. THE Secret_Scanner SHALL print each Finding as rule, short commit hash, path and line number, and SHALL NOT print the matched text.
8. WHEN the scan has no Findings, THE Secret_Scanner SHALL exit with code 0; WHEN it has at least one Finding or git fails, THE Secret_Scanner SHALL exit with code 1.
9. WHEN run on the current repository history, THE Secret_Scanner SHALL exit with code 0 with only minimal, documented Allowlist entries.
10. THE Secret_Scanner SHALL use Node built-ins only and start git without a shell.
11. THE CI_Workflow SHALL contain a `secrets` job that checks out with `fetch-depth: 0`, runs the Secret_Scanner, sets `timeout-minutes: 15`, and keeps `permissions: contents: read` as the only permission.

### Requirement 3: Smoke test of the deployment

**User Story:** As the maintainer, I want an automated check of the live site, so that I notice downtime and keep the free instance awake.

#### Acceptance Criteria

1. WHEN `GET /healthz` is requested, THE Smoke_Script SHALL pass its `healthz` check only if the status is 200.
2. WHEN `GET /` is requested, THE Smoke_Script SHALL pass its `root` check only if the status is 200 and the headers `content-security-policy` and `x-content-type-options` are present.
3. WHEN `GET /api/scenarios` is requested, THE Smoke_Script SHALL pass its `scenarios` check only if the response lists exactly 5 scenarios including `path-traversal`.
4. WHEN the Smoke_Script creates a sandbox and runs `path-traversal`, THE Smoke_Script SHALL pass its `run` check only if the returned trace has at least one step with verdict `DENY`.
5. THE Smoke_Script SHALL apply a timeout to every request, 60 seconds for the first and 15 seconds for each later one by default.
6. IF a check fails, times out, or hits a network error, THEN THE Smoke_Script SHALL print `FAIL <name>: <detail>`, run the remaining checks that do not depend on it, and exit with code 1.
7. WHEN every check passes, THE Smoke_Script SHALL print `PASS <name>` for each and exit with code 0.
8. IF the URL argument is missing or is not an http or https URL, THEN THE Smoke_Script SHALL exit with code 2.
9. THE Smoke_Script SHALL use Node built-ins only.
10. THE Smoke_Workflow SHALL run on `schedule` with cron `*/30 * * * *` and on `workflow_dispatch`, run the Smoke_Script against the Live_URL, set a `timeout-minutes` of at most 15, and request only `permissions: contents: read`.

### Requirement 4: Dependency and supply-chain hygiene

**User Story:** As the maintainer, I want the dependency state and action pinning recorded, so that supply-chain risk is visible.

#### Acceptance Criteria

1. THE Freeze_Doc SHALL record the date and result of `pnpm audit --prod`, or the error text if the command could not complete.
2. WHERE `gh api` resolves a commit SHA for a tag, THE CI_Workflow and Smoke_Workflow SHALL reference that action as `owner/repo@<40-hex SHA> # <tag>`.
3. IF `gh` is unavailable or any SHA lookup fails, THEN THE workflows SHALL keep their tag references and THE Freeze_Doc SHALL record that pinning was skipped and why.
4. THE hardening work SHALL add no entries to any `package.json` `dependencies` or `devDependencies`.

### Requirement 5: Feature freeze

**User Story:** As a solo builder near the deadline, I want a written freeze, so that late changes stay low-risk.

#### Acceptance Criteria

1. THE Freeze_Doc SHALL list the frozen areas: gateway, authority, scenarios, dashboard, dashboard-server, steering security invariants, and Dockerfile behavior.
2. THE Freeze_Doc SHALL state that from its date only bug fixes, documentation and submission artifacts are allowed.
3. WHEN the layout, CI jobs or workflows change because of this spec, THE steering file `tech.md` SHALL be updated to list the new scripts and workflow.
