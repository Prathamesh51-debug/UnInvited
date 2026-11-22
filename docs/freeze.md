# Feature freeze

Date: 2026-11-22.

From this date only bug fixes, documentation and submission artifacts are allowed. New features, refactors and dependency additions need a reason that outweighs the risk of a late change.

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
