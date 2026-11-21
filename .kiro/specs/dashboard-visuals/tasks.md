# Implementation Plan: dashboard-visuals

## Overview

Static mockups first (round 1: fourteen directions, done; round 2: fifteen variations of the kept case board), then the user picks a direction, then the themed dashboard: block facts in the trace, a pure graph model, a hand-built SVG delegation graph, a token inspector, a diff view, a responsive layout, axe and keyboard tests, and a CSP build check. Estimated effort: about 13 hours: about 1 hour for round 1 (done), about 3 hours for round 2 (three parallel batches of about an hour each, plus the index and the checkpoint), and about 11 hours for the dashboard at v02's full fidelity, including about 1.5 hours for the visual parity check (8.3). Total about 15 hours. Run every `pnpm` command after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`. Import `describe`, `it`, `expect` from `vitest`, use the `.js` suffix on relative imports in `packages/*`, and tag property tests as `testing.md` says (`Property n: ...` plus the `// Feature: dashboard-visuals, Property n: <title>` comment). Never pass `numRuns`. Do not write journal entries; the PreTaskExec hook does that. Commits happen only in checkpoint tasks, and agents run each git command as its own sequential step (never parallel, never chained). Never write `.kiro/settings/`. Biscuit loads only through `@uninvited/authority`. No token text, key text, or session ID may reach the trace or the page.

The user picked `v02-conspiracy-corkboard.html` at full fidelity. From 2.1 on, every component and stylesheet follows v02 and the design's "v02 port map": the markup, class names, textures, decorations, and layout come from there, colours come only from `theme.css` tokens, and no element gets a `style` attribute. The pure models, data flow, and test contracts don't change. CI has no build step before typecheck and test: keep the dashboard's `tsconfig.json` `paths` and `vitest.config.ts` alias for `@uninvited/scenarios/trace`, and add a mapping in the same task for any other workspace package a task imports. Fixtures are imported by relative path with type-only imports.

## Tasks

- [x] 1. Mockups and the user's choice
  - [x] 1.1 Build the 14 static mockups and the index
    - Write `docs/design/mockups/index.html` (name and one-line description for every mockup, relative links) and the 14 files named in the design's Mockups section (`01-haunted-manor.html` to `14-forest-path.html`). No React, no `package.json`, no install.
    - Each file is self-contained: CSS in one `<style>` block, no `<script>`, `<link>`, `<img>`, `@import`, external font, CDN, or network request; inline SVG without `xmlns`, CSS gradients, Unicode, and system font stacks only. Each shows the six content blocks from the design word for word, so the user compares style, not content.
    - Each file keeps body text at 4.5 to 1 contrast or better (check the main text and muted text pairs with a throwaway Node one-liner, not committed) and wraps all animation in `@media (prefers-reduced-motion: no-preference)` or disables it under `reduce`.
    - Proof: `(Get-ChildItem docs/design/mockups -Filter *.html).Count` prints `15`, and `Select-String -Path docs/design/mockups/*.html -Pattern 'https?://|@import|<script|<link|<img|<iframe'` prints nothing.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [x] 1.2 Checkpoint: commit the mockups, then stop for the user's choice
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - In `design.md`, keep the "Applied direction" section as a placeholder and add the list of the 15 mockup files with the status "awaiting the user's choice". Run `git status --short`, leave `.vscode/` untracked, and commit by explicit path, one git command per tool call: `docs(spec): add dashboard-visuals spec` (`.kiro/specs/dashboard-visuals/`), then `docs(design): add 14 dashboard mockups` (`docs/design/mockups/`). Never push here.
    - **Do not continue until the user has picked.** Stop and ask which direction to apply, or which mix (for example "11 with the manor graph from 1"). The orchestrator asks the question and passes the answer to task 2.1. No later task starts before the answer.
    - _Requirements: 1.6_

  - [x] 1.3 Build variations v01 to v05 with screenshot review
    - Write only these five mockup files in `docs/design/mockups/`, one per row of the design's round-2 table: `v01-noir-precinct.html`, `v02-conspiracy-corkboard.html`, `v03-chain-of-custody.html`, `v04-classified-dossier.html`, `v05-interrogation-chalkboard.html`. Tasks 1.4 and 1.5 write the other ten in the same wave, so touch no other repo file (the journal entry the hook asks for is separate).
    - Copy the six content blocks from `08-case-board.html` word for word, then give each file the concept, signature motif, composition, palette, and type from its table row, keeping the investigation-board metaphor. Changing colours alone isn't enough.
    - Follow the design's round-2 rules and feasibility rule: one `<style>` block; no `style` attribute, `<script>`, `<link>`, `<img>`, SVG `<image>`, `@import`, external font, or request; inline SVG without `xmlns`; per-card tilt through classes; body and muted text at 4.5 to 1 or better (check with a throwaway Node one-liner, nothing saved in the repo); animation only under `prefers-reduced-motion: no-preference`.
    - Run the design's screenshot self-review on each file with `$task = '1.3'`: render at 1280 px and 375 px wide into `$env:TEMP`, view every PNG, fix, and render again until each page looks finished. If no headless browser works, say so in the task report and skip this step; don't install a browser.
    - Proof: `(Get-ChildItem 'docs/design/mockups/v0[1-5]-*.html').Count` prints `5`, and `Select-String -Path 'docs/design/mockups/v0[1-5]-*.html' -Pattern 'https?://|@import|<script|<link|<img|<iframe'` prints nothing.
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.9, 1.10, 1.11, 1.12_

  - [x] 1.4 Build variations v06 to v10 with screenshot review
    - Write only these five mockup files in `docs/design/mockups/`, one per row of the design's round-2 table: `v06-suspect-lineup.html`, `v07-victorian-study.html`, `v08-heist-blueprint.html`, `v09-night-shift-desk.html`, `v10-paranormal-investigator.html`. Tasks 1.3 and 1.5 write the other ten in the same wave, so touch no other repo file (the journal entry the hook asks for is separate).
    - Copy the six content blocks from `08-case-board.html` word for word, then give each file the concept, signature motif, composition, palette, and type from its table row, keeping the investigation-board metaphor. Changing colours alone isn't enough.
    - Follow the design's round-2 rules and feasibility rule: one `<style>` block; no `style` attribute, `<script>`, `<link>`, `<img>`, SVG `<image>`, `@import`, external font, or request; inline SVG without `xmlns`; per-card tilt through classes; body and muted text at 4.5 to 1 or better (check with a throwaway Node one-liner, nothing saved in the repo); animation only under `prefers-reduced-motion: no-preference`.
    - Run the design's screenshot self-review on each file with `$task = '1.4'`: render at 1280 px and 375 px wide into `$env:TEMP`, view every PNG, fix, and render again until each page looks finished. If no headless browser works, say so in the task report and skip this step; don't install a browser.
    - Proof: `(Get-ChildItem 'docs/design/mockups/v0[6-9]-*.html', 'docs/design/mockups/v10-*.html').Count` prints `5`, and `Select-String -Path 'docs/design/mockups/v0[6-9]-*.html', 'docs/design/mockups/v10-*.html' -Pattern 'https?://|@import|<script|<link|<img|<iframe'` prints nothing.
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.9, 1.10, 1.11, 1.12_

  - [x] 1.5 Build variations v11 to v15 with screenshot review
    - Write only these five mockup files in `docs/design/mockups/`, one per row of the design's round-2 table: `v11-glass-board.html`, `v12-dinner-party.html`, `v13-red-thread-minimal.html`, `v14-crime-scene-tape.html`, `v15-codebreakers-board.html`. Tasks 1.3 and 1.4 write the other ten in the same wave, so touch no other repo file (the journal entry the hook asks for is separate).
    - Copy the six content blocks from `08-case-board.html` word for word, then give each file the concept, signature motif, composition, palette, and type from its table row, keeping the investigation-board metaphor. Changing colours alone isn't enough.
    - Follow the design's round-2 rules and feasibility rule: one `<style>` block; no `style` attribute, `<script>`, `<link>`, `<img>`, SVG `<image>`, `@import`, external font, or request; inline SVG without `xmlns`; per-card tilt through classes; body and muted text at 4.5 to 1 or better (check with a throwaway Node one-liner, nothing saved in the repo); animation only under `prefers-reduced-motion: no-preference`.
    - Run the design's screenshot self-review on each file with `$task = '1.5'`: render at 1280 px and 375 px wide into `$env:TEMP`, view every PNG, fix, and render again until each page looks finished. If no headless browser works, say so in the task report and skip this step; don't install a browser.
    - Proof: `(Get-ChildItem 'docs/design/mockups/v1[1-5]-*.html').Count` prints `5`, and `Select-String -Path 'docs/design/mockups/v1[1-5]-*.html' -Pattern 'https?://|@import|<script|<link|<img|<iframe'` prints nothing.
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.9, 1.10, 1.11, 1.12_

  - [x] 1.6 Remove the rejected mockups and rewrite the index
    - Delete the 13 rejected round-1 files one at a time by exact name: `01-haunted-manor.html`, `02-gothic-grimoire.html`, `03-vampires-invitation.html`, `04-ouija-board.html`, `05-crypt-terminal.html`, `06-stained-glass.html`, `07-seance-candlelight.html`, `09-moonlit-graveyard.html`, `10-synthwave-hallows.html`, `11-ink-and-bone.html`, `12-haunted-mirror.html`, `13-tarot-spread.html`, `14-forest-path.html` (recoverable from git commit `d7bfd24`). Use no wildcard: `0*.html` would also match `08-case-board.html`, which stays unchanged.
    - Rewrite `index.html`: #8 first, labelled "kept from round 1", then v01 to v15 in order, each with its name, its one-line concept from the design's table, and a relative link. Replace the intro text, which still speaks of fourteen directions. Follow the same no-network rules as the mockups: one `<style>` block, no script, external font, image, or request, and body text at 4.5 to 1 or better.
    - Check that every `href` in `index.html` names a file that exists in the folder.
    - Proof: `(Get-ChildItem docs/design/mockups -Filter *.html).Count` prints `17` (index, #8, and 15 variations), and `Select-String -Path docs/design/mockups/*.html -Pattern 'https?://|@import|<script|<link|<img|<iframe'` prints nothing.
    - _Requirements: 1.3, 1.4, 1.7, 1.8, 1.13_

  - [x] 1.7 Checkpoint: commit round 2, then stop for the user's choice
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck`.
    - Run `git status --short`, leave `.vscode/` untracked, and confirm that `08-case-board.html` is not listed. Run each git command as its own sequential tool call (never parallel, never chained), and never push. Commit the mockups with `git add -A -- docs/design/mockups/` and the message `docs(design): replace mockups with 15 variations of the case board`. The pathspec keeps `-A` inside that folder and records the 13 deletions; this is the one allowed exception to the steering rule against `git add -A`.
    - Commit the spec edits separately: `git add .kiro/specs/dashboard-visuals/`, message `docs(spec): plan mockup round 2 in dashboard-visuals`. Then write this task's journal entry (the hook's step) and commit the journal entries separately: stage each new `docs/kiro-journal/*-dashboard-visuals-*.md` file that `git status --short` lists by explicit path, message `docs(kiro): add journal entries for mockup round 2`.
    - **Do not continue until the user has picked.** Stop and ask which file to apply (#8 or one of v01 to v15), or which mix (for example "v11 with v08's blueprint graph"). The orchestrator asks the question and passes the answer to task 2.1. No later task starts before the answer.
    - Note: the user has already picked `v02-conspiracy-corkboard.html` at full fidelity ("do it full to full same"), so the stop-and-ask step is satisfied. Record that answer in the task report and pass it to task 2.1; don't ask again.
    - Proof: `git log --oneline -3` shows the three commits, and `git status --short -- docs/design/mockups/ .kiro/specs/dashboard-visuals/ 'docs/kiro-journal/*dashboard-visuals*'` prints nothing.
    - _Requirements: 1.6, 1.8, 1.14_

- [x] 2. Foundation
  - [x] 2.1 Apply the chosen direction as theme tokens (needs the user's pick from 1.7)
    - Write `apps/dashboard/src/theme.css` from `v02-conspiracy-corkboard.html` with the token groups from the design as `:root` custom properties (literal hex for every `--color-*`, system font stacks, no `@font-face`, no `url()`). Copy the values from the design's "Applied direction" tables, including the `--deco-*` texture gradients and `--shadow-*` values, which may use `rgba()` as v02 does. Where a v02 detail needs an asset the CSP forbids, use the replacement the port map names.
    - Add `import './theme.css';` to `src/main.tsx` (this task owns `main.tsx` and `theme.css`). Fill in the "Applied direction" section of `design.md`: confirm the chosen direction (v02 at full fidelity), the token values as written to `theme.css`, and any omitted details.
    - Write or confirm the design's "v02 port map" section, including the CSS tokens for the textures (cork, paper, torn edge, sticky notes, push pins) and the SVG markup for the cork grain and the cellar dots. Fix any row that disagrees with v02's `<style>` or markup.
    - `test/theme.test.ts`: every listed token exists; `--color-*` tokens are hex; font tokens contain no `url(`; the `--deco-*` tokens for cork, paper, torn edge, sticky, and the four pins exist; the WCAG ratio of each required pair in the design meets its minimum, including `room-lit-edge` against `bg` (a small pure `contrast(hexA, hexB)` helper in the test file).
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/theme.test.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 9.4, 11.1, 11.3_

  - [x] 2.2 Add accessibility and property-test dependencies (runs alone in its wave)
    - Run `npm view axe-core version` and `npm view jsdom version`, then `pnpm --filter @uninvited/dashboard add -D --save-exact axe-core@<version> jsdom@<version>`. Add `"fast-check": "catalog:"` to the dashboard's devDependencies and run `pnpm install`. If pnpm reports an ignored build script, allow it in `onlyBuiltDependencies` only if tests fail without it.
    - Edit `apps/dashboard/vitest.config.ts` (this task owns it) to add `setupFiles: ['../../packages/test-setup/src/fast-check.ts']`. Do not touch `tsconfig.json` paths, and do not add `@xyflow/react`.
    - Confirm `pnpm-lock.yaml` changed, the two new pins have no `^` or `~`, and the existing dashboard tests still pass.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/labels.test.ts test/api.test.ts`
    - _Requirements: 9.1, 10.5_

- [x] 3. Trace data
  - [x] 3.1 Add `BlockView`, `perBlock`, `from`, and `call` to the trace and the runner
    - `packages/scenarios/src/trace.ts` (still no imports): `BlockView`, `ChainSummary.perBlock?`, `TraceStep.from?`, `TraceStep.call?`, exactly as in the design. This task owns `trace.ts` and `runner.ts`.
    - `runner.ts`: keep `views: Record<AgentId, BlockView[]>` built from the invite and narrow specs (never from token text), copy views on `swap_token`, set `chain.perBlock` (length equals `chain.blocks`), set `from` on narrow and swap_token steps and `call` (`tool`, `path` from `args.path`) on call steps.
    - Update the pinned `chain` expectation in `test/scenarios.test.ts` and add `test/blocks.test.ts`: per-block facts for each of the five scenarios (block 0 tools, prefixes, `expiresInSeconds` 3600, `boundTools` for `stale-token-after-swap`; block 2 `sessionBound` true), `perBlock.length === blocks`, `call` and `from` values, and the trace JSON holds no serialized token, key text, session ID, or timestamp. Add a test that `trace.ts` has no `import` line.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/scenarios.test.ts test/blocks.test.ts test/runner.test.ts test/format.test.ts`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [x] 3.2 Trace fixtures, drift guard, and the event helper
    - `packages/scenarios/test/fixtures/traces.ts` (type-only imports from `../../src/trace.js`): five hand-built `ScenarioTrace` objects keyed by scenario name, matching the pinned rows, `chain` values, `perBlock`, `call`, and `from` of `scenarios.test.ts`; the changeling-swap fixture's last step carries an audit entry with the `description` diff.
    - `packages/scenarios/test/fixtures-drift.test.ts`: run the real runner for each scenario and compare, step by step, agent, op, verdict, reasons, `from`, `call`, `chain`, and the diff field names against the fixture.
    - `apps/dashboard/test/events.ts` (imports the fixtures by relative path): `traceEvents(trace): SandboxEvent[]` returns `run_started`, one `trace` event per step, and `run_finished`, with increasing ids.
    - Proof: `pnpm --filter @uninvited/scenarios exec vitest run test/fixtures-drift.test.ts`
    - _Requirements: 3.1, 3.5, 10.4_

- [x] 4. Graph model
  - [x] 4.1 Run selection, rooms, and the pure graph model
    - `src/model/run.ts` (`currentRun(events)`: steps after the latest `run_started`, deduped by event id), `src/model/rooms.ts` (`roomOf`, `ROOM_LABEL`: the study, other cases, the cellar), `src/model/graph.ts` (`buildGraph`, `STATE_LABEL` with "Allowed", "UnInvited (denied)", "Not who you invited"), following the design's algorithm.
    - `test/graph.test.ts` and `test/run.test.ts`: each of the five fixtures gives the expected agents, edge states, room states, and door marks (escalation: two `blocked` edges, study lit by the earlier call where present; changeling: `changed` and the crypt door marked; stale-token: `changed`; path-traversal: `blocked` at the study; mail call targets the mailer); an `authority_denied` crypt DENY without a prior `change_tool` stays `blocked`; two runs in one event list show only the second.
    - `test/graph.property.test.ts`, with generators for steps (hostile paths, random reasons): **Property 1: Call edges mirror call verdicts**, **Property 2: Graph building is monotonic over prefixes**, **Property 3: Room assignment follows the path prefix**.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/graph.test.ts test/run.test.ts test/graph.property.test.ts`
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 8.1**
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 8.1_

- [x] 5. Components
  - [x] 5.1 Delegation graph SVG component
    - `src/components/DelegationGraph.tsx` (`{ model: GraphModel; scenario?: string }`): renders the markup and class names of port map rows G1 to G16, inside its own `section.card.graph` with the `span.up` stub and the heading "Delegation graph: <scenario>". Fixed layout constants from v02's coordinates, SVG attributes only (no `style`, no inline `<style>`; card rotations are `transform` attributes), the fixed classes from the design next to v02's, `role="img"` with `<title>` and `<desc>`, the visually hidden `<ol class="sr-only">` with one sentence per call, dual labels "Invitation (Biscuit token)" and "Narrowing (attenuation block)", and a `tabindex="0"` `graph-scroll` wrapper with an `aria-label`.
    - Draw it in v02's style: pinned newspaper-clipping cards for the host and agents with mixed push pins, red string threads pin to pin with handwritten "narrow", lit calls ending on a pin at the room, dashed threads with a red bar, handwritten "DENY", and the label at a blocked threshold (the cellar door), the cellar's dot hatching through `fill="url(#graph-dots)"`, and the "NOT WHO YOU INVITED" stamp on a marked door.
    - `test/delegation-graph.test.tsx`: render from each of the five fixtures through `buildGraph`: host, agents, three rooms, and the mailer door are present; a lit edge reaches its room with `room-lit`; blocked and changed edges carry their labels and end at the threshold; the door is marked in the changeling and stale-token fixtures; title, desc, and list sentences exist; `container.querySelector('[style], style')` is null; `STATE_LABEL` strings equal the `describeEvent` labels in `labels.ts` for ALLOW, `authority_denied`, and `tool_quarantined`. Add an assertion that the port-map class names are present: `card graph`, `up`, `gsvg`, `clip`, `clip-shadow`, `pin`, `thread link`, `room-face`, `dots`, `verdict`; `thread cut` and `bar` on blocked edges (escalation fixture); `stamp` on the marked door (changeling fixture).
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/delegation-graph.test.tsx`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 10.4, 11.2, 11.3, 11.6, 11.7, 11.8_

  - [x] 5.2 Token inspector and its pure model
    - `src/model/inspect.ts` (`inspectAgents(steps)`: latest `perBlock` per agent, with fallback to block count and labels when `perBlock` is absent; `blockFacts(block)`: rows for tools, rooms with names, expiry, session-bound, fingerprint-bound tools, with "unchanged" for absent fields) and `src/components/TokenInspector.tsx`, which renders the markup and class names of port map rows I1 to I6: its own `section.card.inspector` with the `span.up` stub and the heading "Token inspector", one `details.inspector-agent` per agent (the last one `open`, the heading `h3` in its `summary`), `ol.blocks` with one `li.inspector-block` per block, a red `span.seal` numeral in each `h4`, the fact rows as `ul > li` with `code`, the dual labels from the design, and the caption `p.cap` "No token text is shown."
    - `test/inspector.test.tsx`: C's three blocks from the escalation fixture show the pinned facts ("/case/42/ (the study)", "expires in 1 hour", session-bound yes only on block 2, "unchanged" where fields are absent); the stale-token fixture shows the bound tool; a step with `chain` but no `perBlock` shows the fallback; the rendered text matches no `/[A-Za-z0-9_-]{40,}/` run and contains no session-like ID. Add an assertion that the port-map class names are present: `card inspector`, `up`, `inspector-agent`, `blocks`, `inspector-block`, `seal`, `cap`, and that only the last `details` is open.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/inspector.test.tsx`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 11.2_

  - [x] 5.3 Diff panel with text-only rendering
    - `src/components/DiffPanel.tsx` (`{ steps }`), with the markup and class names of port map rows D1 to D4: its own `section.card.diff` with the `span.up` stub; every audit entry with a `diff`; the heading "Not who you invited (fingerprint changed)"; the tool name in `p.diff-tool`; a `table.diff-table` with Field, "Invited version", and "Current version" columns and the values in `td.old` and `td.new`; values as React text children only; and the empty state `p.cap.diff-empty` "No tool has changed since you approved it."
    - `test/diff.test.tsx`: the changeling fixture shows `description`, the old and new text; a value `<img src=x onerror=alert(1)>` appears as literal text and `container.querySelector('img')` is null; the empty state; a hygiene check that no file under `src/` contains `dangerouslySetInnerHTML` or `innerHTML`. Add an assertion that the port-map class names are present: `card diff`, `up`, `diff-tool`, `diff-table`, `old`, `new` (changeling fixture) and `diff-empty` (escalation fixture).
    - `test/diff.property.test.tsx`: **Property 4: Diff values render as inert text**, comparing the element count for generated strings against harmless values (call `cleanup` between runs).
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/diff.test.tsx test/diff.property.test.tsx`
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5**
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 11.2_

  - [x] 5.4 Launcher and event log polish
    - Edit `src/components/Launcher.tsx` (labelled group, buttons keep their titles as names) and `src/components/EventLog.tsx` (a `<div role="log" aria-live="polite" aria-label="Event log">` wrapping the `<ol>`; dedup by event id stays), and `src/labels.ts` (keep the existing strings; the line for a denial shows both labels, "UnInvited (denied)" or "Not who you invited (fingerprint changed)", plus the reason code; add the additive `parts` field from the port map's Event log section without changing `key`, `label`, `tone`, or `text`). No `style` props.
    - Render the markup and class names the port map gives: `Launcher` rows L1 to L3 (`section.card.launcher` with the heading "Launcher", `div.btns[role=group]` of sticky-note buttons, `button.on` for a new optional `current` prop, and `children` rendered after the buttons for the toolbar and notice); `EventLog` rows E1 to E4 (`section.card.log` with the `span.up` stub and the heading "Event log", `div.event-log` > `ol.evs` > `li.event.event-<tone>` with `span.n`, `span.event-text`, `b.v` "ALLOW" or "DENY", `span.event-label`, `code` reasons, and `span.chain`).
    - Update `test/event-log.test.tsx` and `test/labels.test.ts`: dedup by id, `role="log"` is not on a list element, the dual labels and "Invitation (Biscuit token)" chain line appear, and the reason code is always present. Add assertions that the port-map class names are present: `card log`, `up`, `event-log`, `evs`, `event`, `event-allow`, `event-deny`, `n`, `v`, `event-label` in the event log; and in a new `test/launcher.test.tsx`, `card launcher`, `btns`, and `on` only on the button named by `current`.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/event-log.test.tsx test/labels.test.ts test/launcher.test.tsx`
    - _Requirements: 8.2, 8.3, 9.5, 11.2, 11.5, 11.10, 11.16_

- [x] 6. Assembly
  - [x] 6.1 Wire the graph, inspector, and diff into the app
    - Edit `src/App.tsx` (this task owns it): derive `steps` with `currentRun(events)` and the shown scenario from the latest `run_started` event, then render `Launcher` (with `current`, and the toolbar and notice as its children), `DelegationGraph` (from `buildGraph`, with `scenario`), `TokenInspector`, `DiffPanel`, and `EventLog`. Each panel component renders its own `section.card`. Reset clears all views. Keep the existing sandbox, expiry, and 429 behavior.
    - The layout follows v02's composition at 1280 px (port map rows B1 to B12 and M1 to M3): `div.app.page` holds `svg.cork` (the cork-grain filter, applied through the `filter` attribute), `header.top` (the `.deco` SVG with its data-driven first note, then `div.title` with the `h1` and `p.sub.tagline`), and `main.board` with `svg.threads`, then the launcher, graph, inspector, diff, and log cards in v02's DOM order, then the data-driven `div.note`. Split the markup into an exported stateless `Board` component that `App` renders with its state, so the visual parity check can render it with `renderToStaticMarkup`.
    - Update `test/fake-api.ts` if needed, and extend `test/app.test.tsx`: after `traceEvents` for each of the five fixtures the graph, inspector, and (for changeling-swap) diff appear; a second run replaces the first run's visuals; reset empties them; and `container.querySelector('[style]')` is null for every fixture, keeping the existing CSP-safety check. Scope the existing `li` counts to `.event-log li`, because the graph and inspector now add list items. Add assertions that the port-map class names are present (`app page`, `cork`, `top`, `title`, `deco`, `board`, `threads`, `note`, and the five `card` panels in v02's order), that `svg.cork`, `svg.threads`, `.deco`, `.note`, and every `span.up` are `aria-hidden`, that the escalation fixture's note lists its allowed and denied step numbers, and that `on` marks only the shown scenario's button.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/app.test.tsx`
    - _Requirements: 8.1, 8.4, 10.4, 11.2, 11.4, 11.9, 11.11, 11.12, 11.16_

- [x] 7. Layout styles
  - [x] 7.1 Responsive layout, focus, and reduced motion in `styles.css`
    - Port v02's CSS into `src/styles.css` (this task owns it) and `theme.css`, adapted to the port-map class names: every rule of v02's `<style>` block, with v02's element selectors renamed as the port map says (`section` to `.card`, `main` to `.board`, `table` to `.diff-table`, `button` to `.btns button`, and so on), every colour, gradient, and shadow as `var(--...)` from `theme.css`, and card tilts as class or `:nth-child` rules. v02's custom properties already live in `theme.css` from 2.1; if a v02 value has no token yet, add it to `theme.css` and to the design's token tables, and change nothing else there.
    - Layout matches v02: one column below 1000px (threads and note hidden, `span.up` stubs shown), the 12-column board grid from 1000px (port map row M3), and v02's narrow frame at 640px and below, so the page at 375 px matches v02 (row M4). Also: `.graph-scroll { overflow-x: auto }` with `.gsvg { min-width: 560px }`; `.sr-only`; the edge, room, and door state classes; v02's thread draw-in and fade animations only inside `prefers-reduced-motion: no-preference`; `:focus-visible` with a 3 px `var(--color-focus)` outline at v02's 4 px offset; and the `prefers-reduced-motion: reduce` block that removes every animation and transition. No `@font-face`, `@import`, or `url()`.
    - Keep reduced motion and visible focus. If a v02 focus or contrast detail fails accessibility, change only that detail and record it in the design's "Accessibility deviations from v02" and in the task report.
    - `test/styles.test.ts` (CSS text checks): no hex, `rgb(`, or `hsl(` literal in `styles.css` or in any `src/**/*.tsx`; no `url(` in `styles.css`; the reduced-motion block, the `:focus-visible` rule, the `.graph-scroll` rule, a `min-width: 1000px` media query with a 12-column grid on `.board`, and a `max-width: 640px` media query exist; rules exist for the port-map classes `.card::before`, `.card::after`, `.btns button:nth-child`, `.inspector-block:nth-child`, `.thread`, `.bar`, and `.note`; no fixed `width` above 375 px outside `.graph-scroll`; `index.html` has the viewport meta tag.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/styles.test.ts test/theme.test.ts`
    - _Requirements: 2.4, 5.6, 8.5, 8.6, 8.7, 9.3, 11.3, 11.4, 11.5, 11.12, 11.13, 11.14, 11.15_

- [x] 8. Accessibility and build checks
  - [x] 8.1 Axe and keyboard tests in jsdom
    - `test/a11y.test.tsx` starting with `// @vitest-environment jsdom`: for each of the five fixtures, render `App` with the fake API, feed `traceEvents`, and run `axe.run` with `color-contrast` disabled (contrast is covered by `theme.test.ts`); expect zero violations and print any violation id and node on failure.
    - Keyboard test: collect the buttons and the `[tabindex="0"]` regions, focus each in DOM order, and assert `document.activeElement` is that element and none is disabled or `tabindex="-1"` (except buttons disabled during a run). Fix any component or markup issue that axe finds (8.1 and, in its own later wave, 8.3 are the only tasks allowed to touch components after 7.1; 8.1 only to fix axe findings).
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/a11y.test.tsx`
    - _Requirements: 9.1, 9.2, 9.5_

  - [x] 8.2 CSP build check through the Vite API
    - `test/dist-build.test.ts`: call `build({ root: process.cwd(), logLevel: 'silent', build: { outDir: <os temp dir>, emptyOutDir: true } })` (60 s timeout on the test), then read `index.html` and every emitted `.css` and `.js` file: no script with a body, no `<style>` element, no `style=` attribute; every `src` and `href` is relative or same-origin; no `@font-face`, no `@import`, no `url(` pointing at `http:`, `https:`, or `//`; remove the temp directory afterwards. Keep the existing `test/dist.test.ts` unchanged.
    - Proof: `pnpm --filter @uninvited/dashboard exec vitest run test/dist-build.test.ts test/dist.test.ts`
    - _Requirements: 8.7, 10.1, 10.2, 10.3_

  - [x] 8.3 Visual parity check against v02 (runs alone in its wave, after 8.1 and 8.2)
    - Run the procedure in the design's "Visual parity check" section: build the CSS with `vite build` into `$env:TEMP\uninvited-parity\dist`; render the exported `Board` with each of the five fixture traces through `react-dom/server` `renderToStaticMarkup` into temporary static pages with the built CSS inlined (a throwaway `render.mjs` in `$env:TEMP\uninvited-parity\`); screenshot those pages and `docs/design/mockups/v02-conspiracy-corkboard.html` with headless Edge at 1280 px and 375 px, using the round-2 screenshot commands with `$task = '8.3'`; view the PNGs side by side and fix differences until they match.
    - Keep everything in `$env:TEMP`. Never commit the pages, the CSS copy, the script, or the PNGs. Interactive states (pressed buttons, live updates) aren't part of the check, and exact pixels aren't required: the layout, palette, type, textures, decorations, and each panel's look must match, so that a person comparing them side by side sees the same design.
    - Edit `src/styles.css`, `src/theme.css`, and component markup (`src/App.tsx`, `src/components/*.tsx`) only to fix parity. After the last edit, rerun the tests of every edited component plus `test/theme.test.ts`, `test/styles.test.ts`, `test/a11y.test.tsx`, and `test/dist-build.test.ts`. If a fix would change a contrast or focus detail, follow 7.1's rule: change only that detail and record it in the design's "Accessibility deviations from v02".
    - If no headless browser works, say so in the task report, skip the screenshots, and leave the comparison to the user; don't install a browser.
    - Proof: the PNGs `uninvited-parity-<name>-1280.png` and `-375.png` for `v02-conspiracy-corkboard` and the five scenarios exist in `$env:TEMP`; the task report lists their paths and each difference found and fixed; and, after any edit, `pnpm --filter @uninvited/dashboard exec vitest run test/theme.test.ts test/styles.test.ts test/a11y.test.tsx test/dist-build.test.ts <edited components' test files>` passes.
    - _Requirements: 11.2, 11.4, 11.12, 11.13, 11.14, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

- [ ] 9. Final checkpoint
  - [-] 9.1 Checkpoint: verify, commit, push, and check CI
    - Ensure all tests pass, ask the user if questions arise: run `pnpm test` and `pnpm -r typecheck` (P1, P3, NORM, and the isolation property included), with no build step before them.
    - Run `git status --short`, leave `.vscode/` untracked, and commit by explicit path, one `git add` and one `git commit` per tool call, never `git add -A` or `git add .`: `chore(dashboard): add axe-core, jsdom, and fast-check dev dependencies` (dashboard `package.json`, `vitest.config.ts`, `pnpm-lock.yaml`); `feat(scenarios): add per-block facts and call info to the trace` (`trace.ts`, `runner.ts`, scenarios tests and fixtures); `feat(dashboard): apply the chosen theme tokens` (`theme.css`, `main.tsx`, `theme.test.ts`, `design.md`); `feat(dashboard): add graph model and delegation graph` (`src/model`, `DelegationGraph.tsx`, their tests, `test/events.ts`); `feat(dashboard): add token inspector and diff view`; `feat(dashboard): polish launcher and event log and assemble the layout` (`Launcher`, `EventLog`, `labels.ts`, `App.tsx`, `styles.css`, `fake-api.ts`, tests); `test(dashboard): add axe, keyboard, and build checks`.
    - Run `git push` (the user approved this; never force-push), then `gh run list -R Prathamesh51-debug/UnInvited --limit 1` and check both CI jobs (`test` and `docker`). If CI fails, fix the cause in a new commit (first suspect: a missing `paths` or alias entry) and push again.
    - Parity fixes from 8.3 land in the commits above by path (`theme.css`, `styles.css`, components, `App.tsx`, `design.md`); `test/launcher.test.tsx` goes with the launcher and event log commit.
    - In the report, tell the user the friend test is theirs to run: show the dashboard to a friend and note where they hesitate.
    - In the report, add a line asking the user to open the built dashboard locally (build it with `pnpm --filter @uninvited/dashboard build` and serve it through `@uninvited/dashboard-server` or the Docker image in `docs/deploy.md`) and compare it with `docs/design/mockups/v02-conspiracy-corkboard.html` themselves, side by side at 1280 px and 375 px.
    - _Requirements: 10.5, 12.8_

## Notes

- Every task has one proof command that runs only its own test files, so tasks in a wave do not collide. `pnpm add` and `pnpm install` run only in 2.2, alone in its wave. Single owners: `App.tsx` is 6.1; `styles.css` is 7.1; `theme.css` and `main.tsx` are 2.1; `trace.ts` and `runner.ts` are 3.1; the dashboard `package.json` and `vitest.config.ts` are 2.2; `design.md` is 1.2 then 2.1; `index.html` and the round-1 deletions are 1.6; each variation file belongs to the one batch (1.3, 1.4, or 1.5) that builds it. Sequential follow-ups in later waves: 7.1 may add a missing v02 token to `theme.css` and append to the design's "Accessibility deviations from v02"; 8.1 may fix axe findings in components; and 8.3 may also edit `styles.css`, `theme.css`, `App.tsx`, and the component files after 7.1, only to fix parity, in its own wave after 8.1 and 8.2.
- Tasks 1.3, 1.4, and 1.5 share one wave. Each writes only its five files and its own journal entry, and uses its own browser profile folder and PNG names in `$env:TEMP`, so they never collide. None of them edits the spec, `index.html`, or `08-case-board.html`.
- Task 2.1 and everything after 1.7 follow the user's pick. The user has already picked `v02-conspiracy-corkboard.html` at full fidelity, so 1.7 records the answer and doesn't ask; task 1.2 asked for round 1, and that answer started round 2.
- The design's "v02 port map" is the visual contract for 2.1 and 5.1 to 8.3: markup, class names, textures, decorations, and layout come from there. Components generate the data-driven decorations (threads, bars and DENY marks, door stamps, the board note, the selected-button ring) from the trace; purely decorative pieces are static markup or CSS pseudo-elements.
- Task 8.3 runs alone in its wave after 8.1 and 8.2, because it may edit the components that 8.1 may fix and must rerun the axe and build tests after its edits.
- axe is tried only in jsdom (design decision). If axe fails to run there for an environment reason, record the cause in `design.md` and ask the user before changing approach.
- The 375 px layout is checked by CSS text tests and by the 8.3 screenshots; the user's own side-by-side look (9.1) and the friend test are manual checks.
- Out of scope: deploy, Kiro hooks and the Power (Task 12), hardening (Task 13), bring-your-own-key mode, React Flow.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "1.4", "1.5"] },
    { "id": 3, "tasks": ["1.6"] },
    { "id": 4, "tasks": ["1.7"] },
    { "id": 5, "tasks": ["2.2"] },
    { "id": 6, "tasks": ["2.1", "3.1"] },
    { "id": 7, "tasks": ["3.2"] },
    { "id": 8, "tasks": ["4.1", "5.2", "5.3", "5.4"] },
    { "id": 9, "tasks": ["5.1"] },
    { "id": 10, "tasks": ["6.1"] },
    { "id": 11, "tasks": ["7.1"] },
    { "id": 12, "tasks": ["8.1", "8.2"] },
    { "id": 13, "tasks": ["8.3"] },
    { "id": 14, "tasks": ["9.1"] }
  ]
}
```
