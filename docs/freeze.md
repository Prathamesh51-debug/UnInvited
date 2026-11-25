# Feature freeze

Date: 2026-11-22. Lifted at the user's request to start the `engine-remote-rules` spec and the roadmap that follows it (a local console UI, npm packages, a hosted multi-workspace console, human approval of risky calls, change-watch webhooks/GitHub Action/public tracker, and per-task invitations in Kiro). New feature work in the areas below now proceeds under its own specs; this record stays as the audit and pinning result for the period it covered.

From the original date only bug fixes, documentation and submission artifacts were allowed. New features, refactors and dependency additions needed a reason that outweighed the risk of a late change.

## Frozen areas

- Gateway (`packages/gateway`)
- Authority (`packages/authority`)
- Scenarios (`packages/scenarios`)
- Dashboard (`apps/dashboard`)
- Dashboard server (`apps/dashboard-server`)
- Steering security invariants (`.kiro/steering/security-invariants.md`)
- Dockerfile behavior (`Dockerfile`: user, port, health check, environment variables)

## Dependency audit

- Date: 2026-11-22.
- Command: `pnpm audit --prod`.
- Result: no known vulnerabilities found.
- The hardening work added no entries to any `package.json` `dependencies` or `devDependencies`.

## Action pinning

Pinning succeeded. All `gh api` tag lookups worked on 2026-11-22, so `ci.yml` and `smoke.yml` reference each action as `owner/repo@<40-hex SHA> # <tag>`:

| Action | Release |
|---|---|
| `actions/checkout` | v7.0.1 |
| `pnpm/action-setup` | v6.1.1 |
| `actions/setup-node` | v7.1.0 |

## Checks that stay on

- CI `secrets` job: `node scripts/scan-secrets.mjs` over the full git history.
- `smoke.yml`: `node scripts/smoke.mjs https://uninvited.onrender.com` every 30 minutes (GitHub may delay runs).
