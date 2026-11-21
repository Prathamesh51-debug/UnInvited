# Implementation Plan: dashboard-visuals

## Overview

Fourteen static mockups first, then the user picks a direction, then the themed dashboard: block facts in the trace, a pure graph model, a hand-built SVG delegation graph, a token inspector, a diff view, a responsive layout, axe and keyboard tests, and a CSP build check. Estimated effort: about 10 hours, including about 1 hour for the mockups. Run every `pnpm` command after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import `describe`, `it`, `expect` from `vitest`, use the `.js` suffix on relative imports in `packages/*`, and tag property tests as `testing.md` says (`Property n: ...` plus the `// Feature: dashboard-visuals, Property n: <title>` comment). Never pass `numRuns`. Do not write journal entries; the PreTaskExec hook does that. Commits happen only in checkpoint tasks, and agents run each git command as its own sequential step (never parallel, never chained). Never write `.kiro/settings/`. Biscuit loads only through `@uninvited/authority`. No token text, key text, or session ID may reach the trace or the page.

Every task after 2.1 uses only the tokens in `theme.css` and the class names fixed in the design, so nothing depends on which direction the user picks. CI has no build step before typecheck and test: keep the dashboard's `tsconfig.json` `paths` and `vitest.config.ts` alias for `@uninvited/scenarios/trace`, and add a mapping in the same task for any other workspace package a task imports. Fixtures are imported by relative path with type-only imports.

## Tasks

- [ ] 1. Mockups and the user's choice
  - [x] 1.1 Build the 14 static mockups and the index
    - Write `docs/design/mockups/index.html` (name and one-line description for every mockup, relative links) and the 14 files named in the design's Mockups section (`01-haunted-manor.html` to `14-forest-path.html`). No React, no `package.json`, no install.
    - Each file is self-contained: CSS in one `<style>` block, no `<script>`, `<link>`, `<img>`, `@import`, external font, CDN, or network request; inline SVG without `xmlns`, CSS gradients, Unicode, and system font stacks only. Each shows the six content blocks from the design word for word, so the user compares style, not content.
    - Each file keeps body text at 4.5 to 1 contrast or better (check the main text and muted text pairs with a throwaway Node one-liner, not committed) and wraps all animation in `@media (prefers-reduced-motion: no-preference)` or disables it under `reduce`.
    - Proof: `(Get-ChildItem docs/design/mockups -Filter *.html).Count` prints `15`, and `Select-String -Path docs/design/mockups/*.html -Pattern 'https?://|@import|<script|<link|<img|<iframe'` prints nothing.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [-] 1.2 Checkpoint: commit the mockups, then stop for the user's choice
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - In `design.md`, keep the "Applied direction" section as a placeholder and add the list of the 15 mockup files with the status "awaiting the user's choice". Run `git status --short`, leave `.vscode/` untracked, and commit by explicit path, one git command per tool call: `docs(spec): add dashboard-visuals spec` (`.kiro/specs/dashboard-visuals/`), then `docs(design): add 14 dashboard mockups` (`docs/design/mockups/`). Never push here.
    - **Do not continue until the user has picked.** Stop and ask which direction to apply, or which mix (for example "11 with the manor graph from 1"). The orchestrator asks the question and passes the answer to task 2.1. No later task starts before the answer.
    - _Requirements: 1.6_

- [ ] 2. Foundation
  - [~] 2.1 Apply the chosen direction as theme tokens (needs the user's pick from 1.2)
    - Write `apps/dashboard/src/theme.css` with the token groups from the design as `:root` custom properties taken from the chosen mockup (literal hex colours, system font stacks, no `@font-face`, no `url()`). Where a chosen detail needs an asset the CSP forbids, replace it with a gradient or Unicode and note it.
    - Add `import './theme.css';` to `src/main.tsx` (this task owns `main.tsx` and `theme.css`). Replace the "Applied direction" section of `design.md` with the chosen direction, the token values, and any omitted details.
    - `test/theme.test.ts`: every listed token exists; colour tokens are hex; font tokens contain no `url(`; the WCAG ratio of each required pair in the design meets its minimum (a small pure `contrast(hexA, hexB)` helper in the test file).
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/theme.test.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 9.4_

  - [~] 2.2 Add accessibility and property-test dependencies (runs alone in its wave)
    - Run `npm view axe-core version` and `npm view jsdom version`, then `pnpm --filter @uninvited/dashboard add -D --save-exact axe-core@<version> jsdom@<version>`. Add `"fast-check": "catalog:"` to the dashboard's devDependencies and run `pnpm install`. If pnpm reports an ignored build script, allow it in `onlyBuiltDependencies` only if tests fail without it.
    - Edit `apps/dashboard/vitest.config.ts` (this task owns it) to add `setupFiles: ['../../packages/test-setup/src/fast-check.ts']`. Do not touch `tsconfig.json` paths, and do not add `@xyflow/react`.
    - Confirm `pnpm-lock.yaml` changed, the two new pins have no `^` or `~`, and the existing dashboard tests still pass.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/labels.test.ts test/api.test.ts`
    - _Requirements: 9.1, 10.5_

- [ ] 3. Trace data
  - [~] 3.1 Add `BlockView`, `perBlock`, `from`, and `call` to the trace and the runner
    - `packages/scenarios/src/trace.ts` (still no imports): `BlockView`, `ChainSummary.perBlock?`, `TraceStep.from?`, `TraceStep.call?`, exactly as in the design. This task owns `trace.ts` and `runner.ts`.
    - `runner.ts`: keep `views: Record<AgentId, BlockView[]>` built from the invite and narrow specs (never from token text), copy views on `swap_token`, set `chain.perBlock` (length equals `chain.blocks`), set `from` on narrow and swap_token steps and `call` (`tool`, `path` from `args.path`) on call steps.
    - Update the pinned `chain` expectation in `test/scenarios.test.ts` and add `test/blocks.test.ts`: per-block facts for each of the five scenarios (block 0 tools, prefixes, `expiresInSeconds` 3600, `boundTools` for `stale-token-after-swap`; block 2 `sessionBound` true), `perBlock.length === blocks`, `call` and `from` values, and the trace JSON holds no serialized token, key text, session ID, or timestamp. Add a test that `trace.ts` has no `import` line.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/scenarios.test.ts test/blocks.test.ts test/runner.test.ts test/format.test.ts`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [~] 3.2 Trace fixtures, drift guard, and the event helper
    - `packages/scenarios/test/fixtures/traces.ts` (type-only imports from `../../src/trace.js`): five hand-built `ScenarioTrace` objects keyed by scenario name, matching the pinned rows, `chain` values, `perBlock`, `call`, and `from` of `scenarios.test.ts`; the changeling-swap fixture's last step carries an audit entry with the `description` diff.
    - `packages/scenarios/test/fixtures-drift.test.ts`: run the real runner for each scenario and compare, step by step, agent, op, verdict, reasons, `from`, `call`, `chain`, and the diff field names against the fixture.
    - `apps/dashboard/test/events.ts` (imports the fixtures by relative path): `traceEvents(trace): SandboxEvent[]` returns `run_started`, one `trace` event per step, and `run_finished`, with increasing ids.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/fixtures-drift.test.ts`
    - _Requirements: 3.1, 3.5, 10.4_

- [ ] 4. Graph model
  - [~] 4.1 Run selection, rooms, and the pure graph model
    - `src/model/run.ts` (`currentRun(events)`: steps after the latest `run_started`, deduped by event id), `src/model/rooms.ts` (`roomOf`, `ROOM_LABEL`: the study, other cases, the cellar), `src/model/graph.ts` (`buildGraph`, `STATE_LABEL` with "Allowed", "UnInvited (denied)", "Not who you invited"), following the design's algorithm.
    - `test/graph.test.ts` and `test/run.test.ts`: each of the five fixtures gives the expected agents, edge states, room states, and door marks (escalation: two `blocked` edges, study lit by the earlier call where present; changeling: `changed` and the crypt door marked; stale-token: `changed`; path-traversal: `blocked` at the study; mail call targets the mailer); an `authority_denied` crypt DENY without a prior `change_tool` stays `blocked`; two runs in one event list show only the second.
    - `test/graph.property.test.ts`, with generators for steps (hostile paths, random reasons): **Property 1: Call edges mirror call verdicts**, **Property 2: Graph building is monotonic over prefixes**, **Property 3: Room assignment follows the path prefix**.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/graph.test.ts test/run.test.ts test/graph.property.test.ts`
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 8.1**
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 8.1_

- [ ] 5. Components
  - [~] 5.1 Delegation graph SVG component
    - `src/components/DelegationGraph.tsx` (`{ model: GraphModel }`): fixed layout constants, SVG attributes only (no `style`, no inline `<style>`), the classes from the design, `role="img"` with `<title>` and `<desc>`, the visually hidden `<ol class="sr-only">` with one sentence per call, dual labels "Invitation (Biscuit token)" and "Narrowing (attenuation block)", and a `tabindex="0"` `graph-scroll` wrapper with an `aria-label`.
    - `test/delegation-graph.test.tsx`: render from each of the five fixtures through `buildGraph`: host, agents, three rooms, and the mailer door are present; a lit edge reaches its room with `room-lit`; blocked and changed edges carry their labels and end at the threshold; the door is marked in the changeling and stale-token fixtures; title, desc, and list sentences exist; `container.querySelector('[style], style')` is null; `STATE_LABEL` strings equal the `describeEvent` labels in `labels.ts` for ALLOW, `authority_denied`, and `tool_quarantined`.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/delegation-graph.test.tsx`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 10.4_

  - [~] 5.2 Token inspector and its pure model
    - `src/model/inspect.ts` (`inspectAgents(steps)`: latest `perBlock` per agent, with fallback to block count and labels when `perBlock` is absent; `blockFacts(block)`: rows for tools, rooms with names, expiry, session-bound, fingerprint-bound tools, with "unchanged" for absent fields) and `src/components/TokenInspector.tsx` (one section per agent, one `<li>` per block, the dual labels from the design).
    - `test/inspector.test.tsx`: C's three blocks from the escalation fixture show the pinned facts ("/case/42/ (the study)", "expires in 1 hour", session-bound yes only on block 2, "unchanged" where fields are absent); the stale-token fixture shows the bound tool; a step with `chain` but no `perBlock` shows the fallback; the rendered text matches no `/[A-Za-z0-9_-]{40,}/` run and contains no session-like ID.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/inspector.test.tsx`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

  - [~] 5.3 Diff panel with text-only rendering
    - `src/components/DiffPanel.tsx` (`{ steps }`): every audit entry with a `diff`, the heading "Not who you invited (fingerprint changed)", the tool name, a table with Field, "Invited version", and "Current version" columns, values as React text children only, and the empty state "No tool has changed since you approved it."
    - `test/diff.test.tsx`: the changeling fixture shows `description`, the old and new text; a value `<img src=x onerror=alert(1)>` appears as literal text and `container.querySelector('img')` is null; the empty state; a hygiene check that no file under `src/` contains `dangerouslySetInnerHTML` or `innerHTML`.
    - `test/diff.property.test.tsx`: **Property 4: Diff values render as inert text**, comparing the element count for generated strings against harmless values (call `cleanup` between runs).
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/diff.test.tsx test/diff.property.test.tsx`
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5**
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_

  - [~] 5.4 Launcher and event log polish
    - Edit `src/components/Launcher.tsx` (labelled group, buttons keep their titles as names) and `src/components/EventLog.tsx` (a `<div role="log" aria-live="polite" aria-label="Event log">` wrapping the `<ol>`; dedup by event id stays), and `src/labels.ts` (keep the existing strings; the line for a denial shows both labels, "UnInvited (denied)" or "Not who you invited (fingerprint changed)", plus the reason code). Use only the class names fixed in the design; no `style` props.
    - Update `test/event-log.test.tsx` and `test/labels.test.ts`: dedup by id, `role="log"` is not on a list element, the dual labels and "Invitation (Biscuit token)" chain line appear, and the reason code is always present.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/event-log.test.tsx test/labels.test.ts`
    - _Requirements: 8.2, 8.3, 9.5_

- [ ] 6. Assembly
  - [~] 6.1 Wire the graph, inspector, and diff into the app
    - Edit `src/App.tsx` (this task owns it): derive `steps` with `currentRun(events)`, then render `Launcher`, the toolbar, `DelegationGraph` (from `buildGraph`), `TokenInspector`, `DiffPanel`, and `EventLog` in the layout order from the design (header, launcher, graph, inspector and diff, log), each in a `section` with a heading. Reset clears all views. Keep the existing sandbox, expiry, and 429 behavior.
    - Update `test/fake-api.ts` if needed, and extend `test/app.test.tsx`: after `traceEvents` for each of the five fixtures the graph, inspector, and (for changeling-swap) diff appear; a second run replaces the first run's visuals; reset empties them; and `container.querySelector('[style]')` is null for every fixture, keeping the existing CSP-safety check.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/app.test.tsx`
    - _Requirements: 8.1, 8.4, 10.4_

- [ ] 7. Layout styles
  - [~] 7.1 Responsive layout, focus, and reduced motion in `styles.css`
    - Rewrite `src/styles.css` (this task owns it) as layout only: every colour is `var(--...)`; one column by default; two columns for inspector and diff from 56rem; `.graph-scroll { overflow-x: auto }` with the SVG `min-width: 34rem`; `.sr-only`; the classes from the design, including edge, room, and door states; an optional draw-in animation for lit edges; `:focus-visible` with a 3 px `var(--color-focus)` outline; and the `prefers-reduced-motion: reduce` block that removes every animation and transition. No `@font-face`, `@import`, or `url()`.
    - `test/styles.test.ts` (CSS text checks): no hex, `rgb(`, or `hsl(` literal in `styles.css` or in any `src/**/*.tsx`; the reduced-motion block, the `:focus-visible` rule, the `.graph-scroll` rule, and a 56rem media query exist; no fixed `width` above 375 px outside `.graph-scroll`; `index.html` has the viewport meta tag.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/styles.test.ts`
    - _Requirements: 2.4, 5.6, 8.5, 8.6, 8.7, 9.3_

- [ ] 8. Accessibility and build checks
  - [~] 8.1 Axe and keyboard tests in jsdom
    - `test/a11y.test.tsx` starting with `// @vitest-environment jsdom`: for each of the five fixtures, render `App` with the fake API, feed `traceEvents`, and run `axe.run` with `color-contrast` disabled (contrast is covered by `theme.test.ts`); expect zero violations and print any violation id and node on failure.
    - Keyboard test: collect the buttons and the `[tabindex="0"]` regions, focus each in DOM order, and assert `document.activeElement` is that element and none is disabled or `tabindex="-1"` (except buttons disabled during a run). Fix any component or markup issue that axe finds (this is the only task allowed to touch components after wave 7, and only to fix findings).
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/a11y.test.tsx`
    - _Requirements: 9.1, 9.2, 9.5_

  - [~] 8.2 CSP build check through the Vite API
    - `test/dist-build.test.ts`: call `build({ root: process.cwd(), logLevel: 'silent', build: { outDir: <os temp dir>, emptyOutDir: true } })` (60 s timeout on the test), then read `index.html` and every emitted `.css` and `.js` file: no script with a body, no `<style>` element, no `style=` attribute; every `src` and `href` is relative or same-origin; no `@font-face`, no `@import`, no `url(` pointing at `http:`, `https:`, or `//`; remove the temp directory afterwards. Keep the existing `test/dist.test.ts` unchanged.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/dist-build.test.ts test/dist.test.ts`
    - _Requirements: 8.7, 10.1, 10.2, 10.3_

- [ ] 9. Final checkpoint
  - [~] 9.1 Checkpoint: verify, commit, push, and check CI
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck` (P1, P3, NORM, and the isolation property included), with no build step before them.
    - Run `git status --short`, leave `.vscode/` untracked, and commit by explicit path, one `git add` and one `git commit` per tool call, never `git add -A` or `git add .`: `chore(dashboard): add axe-core, jsdom, and fast-check dev dependencies` (dashboard `package.json`, `vitest.config.ts`, `pnpm-lock.yaml`); `feat(scenarios): add per-block facts and call info to the trace` (`trace.ts`, `runner.ts`, scenarios tests and fixtures); `feat(dashboard): apply the chosen theme tokens` (`theme.css`, `main.tsx`, `theme.test.ts`, `design.md`); `feat(dashboard): add graph model and delegation graph` (`src/model`, `DelegationGraph.tsx`, their tests, `test/events.ts`); `feat(dashboard): add token inspector and diff view`; `feat(dashboard): polish launcher and event log and assemble the layout` (`Launcher`, `EventLog`, `labels.ts`, `App.tsx`, `styles.css`, `fake-api.ts`, tests); `test(dashboard): add axe, keyboard, and build checks`.
    - Run `git push` (the user approved this; never force-push), then `gh run list -R Prathamesh51-debug/UnInvited --limit 1` and check both CI jobs (`test` and `docker`). If CI fails, fix the cause in a new commit (first suspect: a missing `paths` or alias entry) and push again.
    - In the report, tell the user the friend test is theirs to run: show the dashboard to a friend and note where they hesitate.
    - _Requirements: 10.5_

## Notes

- Every task has one proof command that runs only its own test files, so tasks in a wave do not collide. `pnpm add` and `pnpm install` run only in 2.2, alone in its wave. Single owners: `App.tsx` is 6.1; `styles.css` is 7.1; `theme.css` and `main.tsx` are 2.1; `trace.ts` and `runner.ts` are 3.1; the dashboard `package.json` and `vitest.config.ts` are 2.2; `design.md` is 1.2 then 2.1.
- Task 2.1 and everything after 1.2 wait for the user's pick; task 1.2 is the only place the choice is asked.
- axe is tried only in jsdom (design decision). If axe fails to run there for an environment reason, record the cause in `design.md` and ask the user before changing approach.
- The 375 px layout is checked by CSS text tests; real layout is a manual check during the friend test.
- Out of scope: deploy, Kiro hooks and the Power (Task 12), hardening (Task 13), bring-your-own-key mode, React Flow.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.1", "3.1"] },
    { "id": 4, "tasks": ["3.2"] },
    { "id": 5, "tasks": ["4.1", "5.2", "5.3", "5.4"] },
    { "id": 6, "tasks": ["5.1"] },
    { "id": 7, "tasks": ["6.1"] },
    { "id": 8, "tasks": ["7.1"] },
    { "id": 9, "tasks": ["8.1", "8.2"] },
    { "id": 10, "tasks": ["9.1"] }
  ]
}
```
