# Design Document

## Overview

Root cause: the Run_Stage never runs `pnpm install`, so there is no `node_modules` and workspace links such as `@uninvited/scenarios` cannot resolve. The fix adds the install and has verification and CI start the Image. No application code changes.

## Architecture

Run_Stage order: setup, manifest COPY lines (already present), the install (as root), the `dist` COPY lines, then `USER app`, `ENV`, `HEALTHCHECK`, `CMD`. Copying `dist` after the install keeps it intact.

```dockerfile
RUN pnpm install --frozen-lockfile --prod --filter @uninvited/dashboard-server...
COPY --from=build /repo/packages/core/dist packages/core/dist
```

The `...` suffix selects the server and its workspace dependencies. Fallback if a runtime import still fails:

```dockerfile
RUN pnpm install --frozen-lockfile && pnpm prune --prod
```

Check during verification: each workspace package's `exports` points at `dist` (the Run_Stage has no `src`), and `@biscuit-auth/biscuit-wasm` is in `packages/authority/node_modules`.

CI job (`docker`), after the build step, in one `run` block:

```sh
docker run -d --name ui -p 8080:8080 -e ALLOWED_HOSTS=localhost:8080,127.0.0.1:8080 uninvited-dashboard:ci
for i in $(seq 1 30); do curl -fsS http://127.0.0.1:8080/healthz && ok=1 && break; sleep 1; done
docker logs ui; docker stop ui
test "$ok" = 1
```

The log dump and stop run in all cases; the final `test` sets the result.

## Components and Interfaces

The components are the Run_Stage, the CI_Docker_Job, and the Deploy_Doc. The only interface is HTTP: GET /healthz returns 200 when the server is up.

## Data Models

None. No data or schema changes.

## Error handling

- Out-of-date lockfile: `--frozen-lockfile` fails the build, as intended.
- Server exits at startup: the poll fails after 30 attempts, and the logs show the error.

## Testing Strategy

No property tests: this is container and CI configuration, verified by starting the Image (smoke test). `apps/dashboard-server/test/deploy-files.test.ts` may assert Dockerfile content; update only assertions the install line breaks.
