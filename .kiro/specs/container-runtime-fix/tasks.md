# Implementation Plan: container-runtime-fix

## Overview

Fix the Run_Stage install, verify it, extend the CI docker job, update the Render notes. Set `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'` before `pnpm`. Commit by explicit path, never push.

## Tasks

- [x] 1. Fix the Dockerfile run stage
  - [x] 1.1 Add the install to the run stage
    - In `Dockerfile`, replace the `UNVERIFIED` comment block with `RUN pnpm install --frozen-lockfile --prod --filter @uninvited/dashboard-server...`, placed before the `COPY --from=build` lines and before `USER app`.
    - Run `pnpm --filter @uninvited/dashboard-server test`; if `deploy-files.test.ts` asserts the old text, update that assertion only.
    - _Requirements: 1.1, 1.3, 1.4, 1.5_

- [x] 2. Verify the run stage
  - [x] 2.1 Verify with Docker or a simulated layout, then finalize the Dockerfile
    - If `docker --version` works: build the image, start it detached on port 8080 with `ALLOWED_HOSTS=localhost:8080,127.0.0.1:8080`, check `/healthz` is 200 and `/` loads, then stop it.
    - If Docker is missing: build with `pnpm -r build`, copy only the files the Run_Stage copies into a clean directory under `$env:TEMP`, run the same install, start `node apps/dashboard-server/dist/main.js` with `HOST=127.0.0.1` and `ALLOWED_HOSTS=127.0.0.1`, check `/healthz` and one scenario request, then stop the process and delete the directory.
    - If a workspace package fails to resolve, use the fallback install from the design and repeat. Confirm `@biscuit-auth/biscuit-wasm` is installed, remove any `UNVERIFIED` text, and report which form worked.
    - _Requirements: 1.2, 1.3, 1.6, 2.1, 2.2_

- [x] 3. Make CI start the image
  - [x] 3.1 Extend the `docker` job
    - In `.github/workflows/ci.yml`, after the `docker build` step, add a step that follows the design's CI snippet.
    - Keep `permissions: contents: read` and both `timeout-minutes: 15`.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

- [x] 4. Update the Render notes
  - [x] 4.1 Edit the Render section of `docs/deploy.md`
    - Name the service `UnInvited`, set `ALLOWED_HOSTS=uninvited.onrender.com`, health check path `/healthz`, and add a note that the Free instance sleeps, so use Starter before judging.
    - _Requirements: 4.1, 4.2_

- [x] 5. Final checkpoint
  - Ensure all tests pass, ask the user if questions arise: run `pnpm -r typecheck` and `pnpm test`, then commit each change (Dockerfile, ci.yml, deploy.md) separately.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["3.1", "4.1"] }
  ]
}
```
