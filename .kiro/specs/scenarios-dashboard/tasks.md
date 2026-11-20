# Implementation Plan: scenarios-dashboard

## Overview

Build `@uninvited/scenarios` (three scripted agents, five scenarios, runner, CLI), `@uninvited/dashboard-server` (sandboxed `node:http` server with SSE), `@uninvited/dashboard` (Vite, React, TypeScript page), and a deploy-ready Docker image with CI build and deploy notes. Estimated effort: about 12 hours. Run every `pnpm` command after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import `describe`, `it`, `expect` from `vitest`, use the `.js` suffix on relative imports in `packages/*` and `apps/dashboard-server`, and tag property tests as `testing.md` says (`Property n: ...` plus the `// Feature: scenarios-dashboard, Property n: <title>` comment). Never pass `numRuns`. Do not write journal entries; the PreTaskExec hook does that. Commits happen only in checkpoint tasks, and agents run each git command as its own sequential step (never parallel, never chained). Never write `.kiro/settings/`. Tests never touch `~/.uninvited`: pass temp directories and never call `defaultKeyDir()`. Biscuit loads only through `@uninvited/authority`. The server and CLI may write to stdout, but never tokens, keys, or full sandbox IDs.

CI has no build step before typecheck and test, so every new package's `tsconfig.json` `paths` and `vitest.config.ts` `resolve.alias` must map every workspace package it imports, directly or through another package's source, to that package's `src/index.ts` (see "CI resolution" in the design). Add the aliases in the same task that adds the import, and confirm with `pnpm -r typecheck` and the package's tests without running any `build`.

## Tasks

- [x] 1. Scaffolding
  - [x] 1.1 Scaffold the three packages and wire resolution (no install)
    - Run `npm view <name> version` for `react`, `react-dom`, `@types/react`, `@types/react-dom`, `@vitejs/plugin-react`, `happy-dom`, `@testing-library/react`, and `@testing-library/dom`; use the exact versions it prints and check each one's peer ranges against React, Vite 8.3.8, and Vitest 5.1.0 (choose compatible versions if the newest conflicts).
    - `packages/scenarios` and `apps/dashboard-server`: `package.json` (private, `type: module`, exports to `dist`; scenarios also exports `./trace` to `dist/trace.js`; scripts `build`, `test`, `typecheck`; workspace and MCP client dependencies as in the design; catalog devDeps), `tsconfig.json` (`types: ["node"]`, `paths` for every needed `@uninvited/*` package), `tsconfig.build.json` (as the gateway's), `vitest.config.ts` (aliases, `include: ['test/**/*.test.ts']`, `setupFiles` pointing at `../test-setup/src/fast-check.ts` or `../../packages/test-setup/src/fast-check.ts`, `testTimeout: 30000`, `passWithNoTests: true`), and `src/index.ts` containing `export {};` (task 2.3 and 3.3 own the final files). Scenarios' `build` builds gateway and demo-servers first; the server's `build` builds scenarios first.
    - `apps/dashboard`: `package.json` (exact pins from above plus `vite` 8.3.8; scripts `dev`, `build` = `vite build`, `test`, `typecheck`), `tsconfig.json` (lib `ES2022` and `DOM`, `jsx: react-jsx`, `module: ESNext`, `moduleResolution: Bundler`, `types: []`, `paths` for `@uninvited/scenarios/trace` only), `vite.config.ts` (React plugin, dev proxy `/api` to `127.0.0.1:8080`), `vitest.config.ts` (`environment: 'happy-dom'`, `include: ['test/**/*.test.{ts,tsx}']`, the same alias), `index.html` with no inline script or style, and `src/main.tsx` placeholder.
    - Do not edit the root `package.json` or `pnpm-workspace.yaml` (`apps/*` is already a glob). Do not install.
    - Proof: `Get-ChildItem packages/scenarios, apps/dashboard-server, apps/dashboard -Filter package.json` lists three files, and `npm view react version` printed the pinned version.
    - _Requirements: 10.1_

  - [x] 1.2 Install and verify resolution
    - Run `pnpm install` (nothing else in this wave). Confirm `pnpm-lock.yaml` changed and the new pins are exact. If pnpm reports ignored build scripts for a new dependency, allow it in `onlyBuiltDependencies` only if its tests or build fail without it, and note why in `tech.md` during task 8.1.
    - Check without building: `pnpm -r typecheck` passes with the placeholder sources, and `pnpm --filter @uninvited/dashboard exec vitest run` reports no tests and passes.
    - Proof: `pnpm install` then `pnpm -r typecheck`
    - _Requirements: 10.1_

- [x] 2. Scenarios package
  - [x] 2.1 Wire types, scenario definitions, and the registry
    - `src/trace.ts` (no imports): `AgentId`, `Verdict`, `ChainSummary`, `AuditView`, `TraceStep`, `ScenarioTrace`, `StepDef`, `ScenarioDef` as in the design.
    - `src/scenarios/*.ts`: the five definitions with the steps in the design table; `src/registry.ts`: `SCENARIO_NAMES`, `SCENARIOS` (name, title), `lookupScenario(name)` (own-property lookup only, so `__proto__` and `constructor` return `undefined`).
    - `test/definitions.test.ts`: names match `SCENARIO_NAMES`; the first step of each is an `invite`; every `narrow` takes from an agent that already holds a token; tools are `crypt__read_file` or `mail__send_export`; prefixes end in `/`; `lookupScenario` rejects `__proto__`, `constructor`, empty, and unknown names.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/definitions.test.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1_

  - [x] 2.2 Runner and scenario verdict tests
    - `src/runner.ts`: `runScenario`, `ScenarioError`, `UnknownScenarioError`, following the design's setup and step semantics (one gateway and session per agent, shared lock, in-memory connector with remembered crypt handles, `change_tool` waiting for every gateway's `refresh` event then `idle()`, `swap_token`, `toView` dropping `ts` and `argsDigest`, chain summaries from the runner's own label lists, `finally` cleanup, `signal` and callbacks). Reuse the setup pattern of `packages/gateway/test/authority-gateway.test.ts`.
    - `test/scenarios.test.ts`: for each of the five scenarios an inline expected array of `[agent, op, verdict, reasons]`, pinned from the first real run and checked against the design table; plus the `changeling-swap` denial text and `description` diff, and the `stale-token-after-swap` authority detail.
    - `test/runner.test.ts`: two runs give equal traces; the trace JSON contains none of the serialized tokens, key text, or session IDs; `onStep` and `onAudit` order; abort removes the run directory; a throwing connector gives `ScenarioError` without secrets; `UnknownScenarioError` creates no directory; `swap_token` denies (C's session-bound token in B's session); binding a session at two hops denies in both sessions (documents the conjunctive-check rule); files appear only under `baseDir` and `keyDir`.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/scenarios.test.ts test/runner.test.ts`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 3.1, 3.2, 3.3, 3.4, 3.5_

  - [x] 2.3 Trace formatter, CLI, package index, and root script
    - `src/format.ts` (`formatTrace`: one line per step, denial and diff lines indented), `src/cli.ts` (`main(argv, io, deps)` with injectable stdout, stderr, and directories; exit codes 0, 1, 2; `mkdtemp` directories removed in `finally`), `bin/scenario.mjs` (imports `../dist/cli.js`, passes `process.argv.slice(2)`), and `src/index.ts` (this task owns it): export the runner, registry, formatter, and types.
    - Root `package.json` (this task owns it): add `"scenario": "pnpm --filter @uninvited/scenarios build && node packages/scenarios/bin/scenario.mjs"`.
    - `test/format.test.ts` and `test/cli.test.ts`: a fixed trace formats to the expected lines; known name gives exit 0 and one line per step; missing and unknown names give exit 2 with usage on stderr and empty stdout; a thrown error gives exit 1; the temp directories are gone afterwards; no token text in the output.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/format.test.ts test/cli.test.ts`
    - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 3. Dashboard server
  - [x] 3.1 Pure modules: config, headers, hosts, rate limiter, body cap, router; invariant 8
    - `src/config.ts` (`loadServerConfig(env)`, `ConfigError`, the table in the design including the refusal to start when `HOST` is non-loopback and `ALLOWED_HOSTS` is empty), `src/headers.ts` (`setSecurityHeaders(res, { hsts })`), `src/hosts.ts` (`hostAllowed`, `originAllowed`), `src/rate-limit.ts` (token bucket with injected clock, eviction, 10 000 cap), `src/body.ts` (`readBody(req, 4096)` that rejects with a 413 marker), `src/router.ts` (method and pattern matching, 404 and 405).
    - Update rule 8 in `.kiro/steering/security-invariants.md`: bind address defaults to `127.0.0.1`, `HOST=0.0.0.0` is allowed only in the container, Host and Origin validation stay required, and `ALLOWED_HOSTS` is mandatory off loopback.
    - Tests: `test/config.test.ts`, `test/hosts.test.ts`, `test/rate-limit.test.ts` (injected clock, `Retry-After`, eviction), `test/body.test.ts`, `test/headers.test.ts`, `test/router.test.ts`. Property tests in `test/rate-limit.property.test.ts` (**Property 2**) and `test/hosts.property.test.ts` (**Property 3**).
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/config.test.ts test/hosts.test.ts test/rate-limit.test.ts test/body.test.ts test/headers.test.ts test/router.test.ts test/rate-limit.property.test.ts test/hosts.property.test.ts`
    - **Property 2: Rate limiter admission bound**
    - **Property 3: Host allow-list matching**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 10.6**
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 10.6_

  - [x] 3.2 Sandbox registry and the isolation property
    - `src/registry.ts` per the design: `create`, `run`, `subscribe`, `reset`, `sweep`, `purgeStale`, `close`; ID shape check before lookup; lazy TTL; cap after sweep; per-sandbox `running` flag; event buffer of 500 with increasing IDs and `Last-Event-ID` replay; at most 5 subscribers; 20 s abort signal passed to the runner (the timeout value is an option so tests use a few milliseconds); injected clock, ID source, and runner.
    - `test/registry.test.ts` with temp directories and a fake runner: cap and `capacity`, TTL expiry with the clock (directories deleted, ID then `not_found`), malformed, unknown, and expired IDs give the same result, `reset` clears the buffer and sends `reset`, `reset` while running gives `busy`, `purgeStale` deletes leftover `sbx-*` directories, replay after a `lastEventId`, subscriber cap, unsubscribe, timeout, `close` removes everything.
    - `test/registry.property.test.ts` (**Property 1**): random sandbox counts and interleavings of run and reset commands with subscribers attached; the fake runner tags each event with its sandbox; assert no subscriber sees a foreign tag and each sandbox's subscribers see all of that sandbox's events. Use short fake runs so 200 runs stay fast.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/registry.test.ts test/registry.property.test.ts`
    - **Property 1: Sandbox event isolation**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 6.4, 6.5, 6.9**
    - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 6.4, 6.5, 6.9_

  - [x] 3.3 HTTP app, SSE, static files, logging, and entry point
    - `src/app.ts` (the request pipeline and handlers from the design, with the global limit of 4 active runs), `src/sse.ts`, `src/static.ts`, `src/log.ts`, `src/main.ts` (reads env, runs `purgeStale`, starts the sweeper timer with `unref`, listens, closes on `SIGTERM`), and `src/index.ts` (this task owns it): export `createApp` and `loadServerConfig`. Add the `start` script `node dist/main.js`.
    - `test/http.test.ts` on `listen(0, '127.0.0.1')` with a fake runner and a temp static directory: create (201, 22-character ID), scenario list, unknown scenario, 404 for unknown and expired IDs, `busy`, `capacity`, `run_timeout`, bad `Host`, bad `Origin`, `/healthz` with any Host, 405, 413, 429 with `Retry-After`, static traversal (`/..%2f`, `%2e%2e`), and the security headers on a success, an error, a static, and an SSE response. Two sandboxes: events and traces never cross.
    - `test/sse.test.ts`: framing (`id`, `event`, `data`), replay with `Last-Event-ID`, live events, keep-alive comment through an injected short interval without extending the TTL, disconnect removes the subscription. `test/real-runner.test.ts`: one `legit-delegation` run through the real runner and the HTTP API. `test/hygiene.test.ts`: no source file under `src/` names the Biscuit package; log output holds no full sandbox ID.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/http.test.ts test/sse.test.ts test/real-runner.test.ts test/hygiene.test.ts`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 7.1, 7.3, 7.6, 8.1, 8.2, 8.3, 8.4, 8.8, 8.9, 8.10_

- [x] 4. Dashboard frontend
  - [x] 4.1 API client and event labels
    - `src/api.ts`: `DashboardApi` over `fetch` and `EventSource` (errors carry the HTTP status and the `Retry-After` seconds), and `src/labels.ts`: `describeEvent` with the labels, tones, and chain line from the design. Imports `import type { ... } from '@uninvited/scenarios/trace'` only.
    - `test/labels.test.ts`: the labels for ALLOW, `authority_denied`, `resource_invalid`, `tool_changed`, `tool_quarantined`, `identity_mismatch`; the chain line shows "Invitation (Biscuit token)" with block count and labels; the reason code is always in the text. `test/api.test.ts` with fake `fetch` and `EventSource`: paths, methods, 404 and 429 errors, event parsing, close.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/labels.test.ts test/api.test.ts`
    - _Requirements: 9.4, 9.5, 9.8, 9.9_

  - [x] 4.2 Launcher, event log, app shell, and build
    - `src/App.tsx`, `src/components/Launcher.tsx`, `src/components/EventLog.tsx`, `src/main.tsx`, `src/styles.css` (minimal; no `style` props, no inline script), per the design: create sandbox on mount, one button per scenario, buttons disabled during a run, log with dedup by event `id`, reset, expired-sandbox notice, 429 message.
    - `test/app.test.tsx` and `test/event-log.test.tsx` with `@testing-library/react`, happy-dom, and a fake `DashboardApi`: the flows in requirement 9, and no element with a `style` attribute in the rendered DOM. `test/dist.test.ts`: if `dist/index.html` exists (use `it.skipIf`), it has no inline script body and no `style=` attribute.
    - Proof: `pnpm --filter @uninvited/dashboard build` then `pnpm --filter @uninvited/dashboard exec vitest run test/app.test.tsx test/event-log.test.tsx test/dist.test.ts`
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10_

- [x] 5. Container and deploy notes
  - [x] 5.1 Dockerfile, `.dockerignore`, deploy notes, and the CI image job
    - `Dockerfile` as in the design (two `node:24-slim` stages, Corepack, `--frozen-lockfile`, prod-only install in the run stage, non-root `app` user, `HOST=0.0.0.0`, `PORT=8080`, `HEALTHCHECK` on `/healthz`, copies only built output plus `packages/demo-servers/servers/crypt-files/` and `apps/dashboard/dist`) and `.dockerignore`. If the prod-only filtered install does not resolve workspace packages, record the fallback in a Dockerfile comment (full install, then `pnpm prune --prod`); CI is the only check.
    - `docs/deploy.md`: build and run commands, the variables `PORT`, `HOST`, `ALLOWED_HOSTS` (and `HSTS`, `CLIENT_IP_HEADER`, `MAX_SANDBOXES`, `SANDBOX_TTL_MS`), why `ALLOWED_HOSTS` is required, and short Fly.io and Render sections with links to each one's docs. No account, no deploy.
    - `.github/workflows/ci.yml` (this task owns it): add a `docker` job on `ubuntu-latest` with `timeout-minutes: 15`, `actions/checkout@v7`, and `docker build -t uninvited-dashboard:ci .`; keep `permissions: contents: read` and the existing `test` job unchanged.
    - `apps/dashboard-server/test/deploy-files.test.ts`: static text checks that the Dockerfile has a non-root `USER`, `HEALTHCHECK`, `corepack`, `HOST=0.0.0.0`, and no `COPY .env`; `.dockerignore` lists the required entries; `deploy.md` names the three variables and both hosts; `ci.yml` has the docker build line and `contents: read`.
    - Proof: `pnpm --filter @uninvited/dashboard-server exec vitest run test/deploy-files.test.ts`
    - _Requirements: 10.2, 10.3, 10.4, 10.5_

- [ ] 6. Checkpoint
  - [-] 6.1 Checkpoint: verify and commit
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck` (P1, P2, P3, and NORM included), with no build step before them.
    - Run `git status --short` and leave `.vscode/` untracked. Stage by explicit path, one `git add` and one `git commit` per step, each as its own sequential tool call, never `git add -A` or `git add .`. Never push here.
    - Commit separately, in this order: `docs(spec): add scenarios-dashboard spec` (`.kiro/specs/scenarios-dashboard/`); `chore(scenarios): scaffold scenarios, server, and dashboard packages` (the package manifests, tsconfigs, Vitest configs, `index.html`, and `pnpm-lock.yaml`); `feat(scenarios): add scripted delegation scenarios and runner` (`packages/scenarios/src`, `test`, minus the CLI files); `feat(scenarios): add scenario CLI` (`cli.ts`, `format.ts`, `bin`, their tests, root `package.json`); `feat(gateway): add sandbox server with limits and SSE` (`apps/dashboard-server/src` and `test`, minus the deploy test); `docs(steering): make the bind address configurable in invariant 8`; `feat(dashboard): add dashboard v1 frontend` (`apps/dashboard`); `chore(ci): add Dockerfile and deploy notes` (`Dockerfile`, `.dockerignore`, `docs/deploy.md`, `deploy-files.test.ts`); `ci(ci): add Docker image build job` (`ci.yml`).
    - _Requirements: 10.1, 10.7_

- [ ]* 7. Optional end-to-end test
  - [ ]* 7.1 Playwright end-to-end test
    - Run `npm view @playwright/test version`, then `pnpm --filter @uninvited/dashboard add -D --save-exact @playwright/test@<version>` (alone in its wave); install the Chromium browser with `pnpm exec playwright install chromium` and tell the user if the download fails instead of retrying.
    - `apps/dashboard/e2e/scenarios.spec.ts` and `playwright.config.ts`: start the built server (`node apps/dashboard-server/dist/main.js` on a free port with `ALLOWED_HOSTS=127.0.0.1`), open the page, click `changeling-swap`, and expect the text "Not who you invited (fingerprint changed)", then reset and expect an empty log. Add an `e2e` script and keep the spec outside Vitest's `include`, so `pnpm test` and CI never run it.
    - Proof: `pnpm --filter @uninvited/dashboard run e2e`
    - _Requirements: 9.1, 9.3, 9.4, 9.7_

- [ ] 8. Final checkpoint
  - [~] 8.1 Checkpoint: docs, verify, commit, and push
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - Update `.kiro/steering/tech.md`: repository layout (`packages/scenarios`, `apps/dashboard-server`, `apps/dashboard`, `Dockerfile`, `docs/deploy.md`), the packages table (React, `@vitejs/plugin-react`, `happy-dom`, Testing Library, `vite` for the dashboard, Playwright if installed), the command `pnpm scenario <name>`, the CI docker job, and the CI-resolution rule for new packages. Add a short README section: running the dashboard locally (`pnpm --filter @uninvited/dashboard build`, then `pnpm --filter @uninvited/dashboard-server build` and `start`), the scenario CLI, and a link to `docs/deploy.md`.
    - Run `git status --short`, leave `.vscode/` untracked, and commit by explicit path, one git command per step: `docs(steering): record scenarios and dashboard in tech.md`; `docs: add dashboard and scenario notes to the README` (`README.md`); and, only if task 7.1 ran, `test(kiro): add dashboard end-to-end test` (`apps/dashboard/e2e`, `playwright.config.ts`, the dashboard `package.json`, `pnpm-lock.yaml`).
    - Run `git push` (the user approved this; never force-push), then `gh run list -R Prathamesh51-debug/UnInvited --limit 1` and report the CI status. If CI fails, fix the cause in a new commit (the first suspect is a missing `paths` or alias entry) and push again.
    - _Requirements: 10.1, 10.5, 10.7_

## Notes

- Task 7.1 is optional (`*`); every other task is required. Properties: 1 (isolation, 3.2), 2 (rate limiter, 3.1), 3 (Host matching, 3.1); P3 and all earlier tests must keep passing.
- Each proof command runs only its own test files, so tasks in the same wave do not collide. `pnpm install` and `pnpm add` run only in 1.2 and 7.1, each alone in its wave. Single owners: root `package.json` is 2.3; `ci.yml` is 5.1; `security-invariants.md` is 3.1; `tech.md` and `README.md` are 8.1; `scenarios/src/index.ts` is 2.3; `dashboard-server/src/index.ts` is 3.3.
- Task 3.3 needs the scenarios `index.ts` from 2.3, and the real-runner test uses the scenarios source through the Vitest alias, not `dist`.
- Docker may not be installed locally. The image is built only in CI.
- Out of scope: spooky theme, React Flow graph, token inspector, diff view (Task 10), bring-your-own-key mode, the Kiro write guard and Power (Task 12), the HTTP MCP transport, and an actual deploy.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "3.1"] },
    { "id": 3, "tasks": ["2.2", "3.2", "4.1"] },
    { "id": 4, "tasks": ["2.3", "4.2", "5.1"] },
    { "id": 5, "tasks": ["3.3"] },
    { "id": 6, "tasks": ["6.1"] },
    { "id": 7, "tasks": ["7.1"] },
    { "id": 8, "tasks": ["8.1"] }
  ]
}
```
