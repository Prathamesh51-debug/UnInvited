# Requirements Document

## Introduction

This spec adds the visual layer to the UnInvited dashboard (roadmap Task 10): static design mockups for the user to choose from (round 1: fourteen directions; round 2: fifteen variations of the kept case board), then a themed delegation graph, token inspector, "Not who you invited" diff view, responsive layout, accessibility tests, and a build check against the strict CSP. The user picked `v02-conspiracy-corkboard.html`, and the dashboard copies it at full fidelity (Requirement 11), confirmed by a visual parity check (Requirement 12). Deploy, Kiro hooks, hardening, and bring-your-own-key mode are out of scope.

## Glossary

- **Mockup_Gallery**: The static HTML files and `index.html` in `docs/design/mockups/`.
- **Mockup_Checkpoint**: The checkpoint task that commits the current Mockup_Round and ends with the user's choice: task 1.7 of the implementation plan (task 1.2 did this for round 1).
- **Mockup_Round**: One set of mockups shown to the user for a choice. Round 1 is the 14 directions built by task 1.1 and committed in git commit `d7bfd24`. Round 2 is the 15 variations of the Kept_Mockup built by tasks 1.3 to 1.6. The latest round built is the current round.
- **Kept_Mockup**: `docs/design/mockups/08-case-board.html`, the only round-1 file the user kept.
- **Variation_File**: One of the 15 round-2 files `v01-noir-precinct.html` to `v15-codebreakers-board.html` named in the design.
- **Investigation_Board**: The metaphor of the Kept_Mockup: cards pinned or connected, a string or line for the delegation path, and evidence for the audit trail.
- **Screenshot_Review**: The check in the design's "Screenshot self-review" subsection: render a mockup with a headless browser at 1280 px and 375 px wide, view the screenshots, and fix the defects they show.
- **Task_Report**: The final message of the agent that executes a task.
- **Theme**: The CSS custom properties in `apps/dashboard/src/theme.css`.
- **Trace**: The typed result of one scenario run (`ScenarioTrace`) with one `TraceStep` per step.
- **Scenario_Runner**: The `runScenario` function in `@uninvited/scenarios`.
- **Block_View**: The per-block facts of an invitation chain (`BlockView` in `trace.ts`).
- **Graph_Model**: The pure function `buildGraph` and its result: agents, call edges, door marks, and room states.
- **Delegation_Graph**: The SVG component that draws the Graph_Model.
- **Token_Inspector**: The component that lists each agent's invitation blocks.
- **Diff_Panel**: The component that shows the per-field tool diff.
- **Event_Log**: The live list of events in the dashboard.
- **Dashboard**: The React page in `apps/dashboard`.
- **Built_Dashboard**: The output of the Vite build of the Dashboard.
- **V02_Mockup**: `docs/design/mockups/v02-conspiracy-corkboard.html`, the Variation_File the user picked, whose CSS and markup are the visual reference.
- **Port_Map**: The design's "v02 port map" section, which maps every visible element of the V02_Mockup to the component and class names that render it, and names the replacement for each V02_Mockup effect the app can't use as is.
- **Visual_Parity_Check**: The procedure in the design's "Visual parity check" section: render the Dashboard with the five fixture traces into temporary static pages, screenshot them and the V02_Mockup at 1280 px and 375 px wide, and fix differences until they match.
- **Fixture_Page**: One temporary static HTML page that the Visual_Parity_Check renders from one fixture trace with the built CSS inlined.
- **Study**: The room `/case/42/*`. **Cellar**: the room `/hr/*`. **Mailer_Door**: the door out of the house for `mail__*` calls.

## Requirements

### Requirement 1: Mockup gallery

**User Story:** As the project owner, I want comparable design samples before the frontend is built (fourteen directions in round 1, then fifteen variations of the kept case board in round 2), so that I can pick a direction by sight.

#### Acceptance Criteria

1. WHILE round 1 is the current Mockup_Round, THE Mockup_Gallery SHALL contain one self-contained `.html` file for each of the 14 named directions, plus an `index.html` that links every file with its name and a one-line description.
2. THE Mockup_Gallery SHALL show in every file the same six content blocks: the "UnInvited" header, a launcher with five scenario buttons, the `escalation-attempt` delegation graph, a token inspector for the third agent's invitation with three blocks, a "Not who you invited" diff panel for a `description` change, and an event log with ALLOW and DENY lines.
3. THE Mockup_Gallery SHALL use no script, external font, CDN, image file, or network request.
4. THE Mockup_Gallery SHALL give body text a contrast ratio of at least 4.5 to 1 against its background.
5. WHILE the user's system requests reduced motion, THE Mockup_Gallery SHALL show no animation.
6. WHEN the mockups are committed, THE Mockup_Checkpoint SHALL stop and ask the user for a direction before any theme or component work starts.
7. WHILE round 2 is the current Mockup_Round, THE Mockup_Gallery SHALL omit the 13 rejected round-1 files (`01-haunted-manor.html` to `07-seance-candlelight.html` and `09-moonlit-graveyard.html` to `14-forest-path.html`), which stay recoverable from git commit `d7bfd24`.
8. WHILE round 2 is the current Mockup_Round, THE Mockup_Gallery SHALL contain the Kept_Mockup unchanged from round 1.
9. WHILE round 2 is the current Mockup_Round, THE Mockup_Gallery SHALL contain the 15 Variation_Files, each showing the six content blocks of the Kept_Mockup word for word.
10. WHILE round 2 is the current Mockup_Round, THE Mockup_Gallery SHALL draw each Variation_File as an Investigation_Board whose palette, type treatment, composition, and signature motif differ from those of every other Variation_File.
11. WHILE round 2 is the current Mockup_Round, THE Mockup_Gallery SHALL build every visual effect of every Variation_File only from class-based CSS in one `<style>` block, inline SVG, Unicode characters, and system font stacks, with no `style` attribute, image, or external font.
12. WHEN a Variation_File is written, THE Task_Report SHALL state that the Screenshot_Review of that file ran at 1280 px and 375 px wide, or that the review was skipped because no headless browser worked.
13. WHILE round 2 is the current Mockup_Round, THE Mockup_Gallery SHALL provide an `index.html` that lists the Kept_Mockup first, labelled "kept from round 1", and then the 15 Variation_Files in order, each with its name, its one-line concept, and a relative link.
14. IF the user has already named the direction before the Mockup_Checkpoint runs, THEN THE Mockup_Checkpoint SHALL record that answer in its Task_Report and continue without asking again.

### Requirement 2: Theme tokens

**User Story:** As a developer, I want every colour in one token file derived from the chosen mockup, so that the components work with any direction.

#### Acceptance Criteria

1. WHEN the user has chosen a direction, THE Theme SHALL define the colour, font, shape, and motion tokens listed in the design as `:root` custom properties derived from that mockup.
2. THE Theme SHALL use only literal hex values for colour tokens and only system font stacks for font tokens.
3. THE Theme SHALL meet the contrast ratios listed in the design for every required token pair.
4. THE Dashboard stylesheets and components SHALL take every colour from a Theme token and contain no colour literal outside `theme.css`.
5. THE design document SHALL record the chosen direction in its "Applied direction" section.

### Requirement 3: Block views in the trace

**User Story:** As a viewer, I want the trace to carry what each invitation block allows, so that the inspector can show it without ever seeing token text.

#### Acceptance Criteria

1. WHEN a scenario step creates or changes an agent's invitation, THE Scenario_Runner SHALL set `chain.perBlock` on that step with one Block_View per block, where the first has kind `invitation` and index 0 and each later one has kind `narrowing` with its `delegatedTo` label.
2. THE Scenario_Runner SHALL set the length of `chain.perBlock` equal to `chain.blocks`.
3. THE Scenario_Runner SHALL record in each Block_View the tools, room prefixes, expiry in seconds, whether the block is bound to a session, and the names of the tools whose fingerprint is bound.
4. THE Trace SHALL contain no serialized token text, key text, session ID, fingerprint value, or timestamp.
5. WHEN a call step runs, THE Scenario_Runner SHALL set `call.tool` and `call.path` on the step, and WHEN a narrow or swap_token step runs, THE Scenario_Runner SHALL set `from` to the sending agent.
6. THE `trace.ts` file SHALL contain no import statements.

### Requirement 4: Graph model

**User Story:** As a developer, I want the graph derived by a pure function from the trace, so that it can be tested without React.

#### Acceptance Criteria

1. WHEN the Graph_Model is built from a list of steps, THE Graph_Model SHALL contain exactly one call edge for each call step that has a verdict, in step order.
2. THE Graph_Model SHALL give an ALLOW call the state `lit` and a DENY call the state `blocked` or `changed`.
3. WHEN a DENY call carries the reason `tool_changed`, `tool_quarantined`, or `identity_mismatch`, THE Graph_Model SHALL give the edge the state `changed` and mark the tool's door.
4. WHEN a DENY call on a `crypt__` tool carries the reason `authority_denied` after a `change_tool` step in the same run, THE Graph_Model SHALL give the edge the state `changed` and mark the tool's door.
5. WHEN the Graph_Model is built from a prefix of a step list, THE Graph_Model SHALL produce agents and edges that are a prefix of those built from the full list.
6. WHEN a path starts with `/hr/`, THE Graph_Model SHALL assign the Cellar, WHEN it starts with `/case/42/`, the Study, and WHEN the tool starts with `mail__`, the Mailer_Door.
7. THE Graph_Model SHALL list an agent only after an invite, narrow, or swap_token step names that agent.

### Requirement 5: Delegation graph

**User Story:** As a viewer, I want to see invitations flow from the host to the agents and calls light or hit a threshold, so that the security model is visible at a glance.

#### Acceptance Criteria

1. WHEN the Delegation_Graph renders a Graph_Model, THE Delegation_Graph SHALL draw the host, each listed agent, the three rooms, and the Mailer_Door as SVG elements.
2. WHEN a call edge has the state `lit`, THE Delegation_Graph SHALL draw the edge to its room and give the room the class `room-lit`.
3. WHEN a call edge has the state `blocked` or `changed`, THE Delegation_Graph SHALL end the edge at the room's threshold and label it "UnInvited (denied)" or "Not who you invited".
4. THE Delegation_Graph SHALL provide an SVG `<title>`, an SVG `<desc>`, and a visually hidden ordered list with one sentence per call.
5. THE Delegation_Graph SHALL render without any `style` attribute and without any inline `<style>` element.
6. WHERE the screen is narrower than the graph, THE Delegation_Graph SHALL sit in a keyboard-focusable region that scrolls horizontally.

### Requirement 6: Token inspector

**User Story:** As a viewer, I want to see what each block of an agent's invitation allows, so that narrowing is easy to verify.

#### Acceptance Criteria

1. WHEN a run has steps with `chain.perBlock`, THE Token_Inspector SHALL show for each agent the latest block list, with one entry per block.
2. THE Token_Inspector SHALL show for each block its allowed tools, room prefixes with room names, expiry, session-bound yes or no, and fingerprint-bound tools.
3. THE Token_Inspector SHALL label block 0 "Invitation (Biscuit token)" and every later block "Narrowing (attenuation block)" together with its `delegatedTo` label.
4. WHEN a narrowing block adds no tool or prefix limit, THE Token_Inspector SHALL show "unchanged" for that field.
5. THE Token_Inspector SHALL show no token text, key text, or session ID.
6. WHEN a step has `chain` without `perBlock`, THE Token_Inspector SHALL show the block count and the `delegatedTo` labels.

### Requirement 7: Diff view

**User Story:** As a viewer, I want a clear "Not who you invited" panel with the old and new tool text, so that I see exactly what changed.

#### Acceptance Criteria

1. WHEN an audit entry in the run has a diff, THE Diff_Panel SHALL show the heading "Not who you invited (fingerprint changed)", the tool name, and for each diff entry the field name, the old value, and the new value.
2. THE Diff_Panel SHALL render every diff value as text and SHALL NOT interpret it as HTML.
3. WHEN a diff value is `<img src=x onerror=alert(1)>`, THE Diff_Panel SHALL render those characters as visible text and create no `img` element.
4. WHEN a run has no diff, THE Diff_Panel SHALL show the text "No tool has changed since you approved it."
5. THE Dashboard source SHALL contain neither `dangerouslySetInnerHTML` nor `innerHTML`.

### Requirement 8: Launcher, event log, and layout

**User Story:** As a viewer, I want one polished page that works on a phone, so that I can run scenarios and read the result anywhere.

#### Acceptance Criteria

1. WHEN the Dashboard receives trace events, THE Dashboard SHALL derive the Delegation_Graph, Token_Inspector, and Diff_Panel from the steps after the latest `run_started` event.
2. WHEN the Dashboard receives two events with the same id, THE Event_Log SHALL show one entry.
3. THE Event_Log SHALL show both labels for an event: "Allowed", "UnInvited (denied)", or "Not who you invited (fingerprint changed)", and the invitation chain as "Invitation (Biscuit token)".
4. WHEN a reset completes, THE Dashboard SHALL clear the Event_Log, the Delegation_Graph, the Token_Inspector, and the Diff_Panel.
5. WHILE the viewport is 375 px wide, THE Dashboard stylesheet SHALL lay the sections out in one column with no fixed width above 375 px outside the scrolling graph region.
6. WHILE the user's system requests reduced motion, THE Dashboard stylesheet SHALL disable every animation and transition.
7. THE Dashboard SHALL load no external font and make no request to another origin.

### Requirement 9: Accessibility

**User Story:** As a user of assistive technology, I want the dashboard to pass automated accessibility checks and work by keyboard, so that every feature is reachable.

#### Acceptance Criteria

1. WHEN the Dashboard has rendered the trace of any of the five scenarios, THE Dashboard SHALL produce zero axe violations.
2. WHEN a user moves through the Dashboard with the Tab key, THE Dashboard SHALL reach every button and every scrollable region.
3. THE Dashboard stylesheet SHALL define a visible `:focus-visible` outline for interactive elements.
4. THE Theme tests SHALL compute the contrast ratio of every required token pair and fail below the ratio in the design.
5. THE Event_Log SHALL use a `role="log"` container that is not a list element.

### Requirement 10: Build and regression checks

**User Story:** As the operator, I want the built page to keep working under the server's strict CSP, so that the visuals do not break the deploy.

#### Acceptance Criteria

1. WHEN the Dashboard is built, THE Built_Dashboard SHALL contain no inline script body, no inline `<style>` element, and no `style` attribute.
2. THE Built_Dashboard SHALL reference every script, stylesheet, and CSS `url()` by a relative or same-origin address.
3. THE Built_Dashboard SHALL contain no `@font-face` rule and no CSS `@import`.
4. WHEN the Dashboard renders any of the five scenario fixtures, THE Dashboard SHALL produce no element with a `style` attribute.
5. THE Dashboard SHALL keep every existing test, including P1, P3, NORM, and the sandbox isolation property, passing.

### Requirement 11: Full-fidelity port of the V02_Mockup

**User Story:** As the project owner, I want the real dashboard to look the same as the V02_Mockup at 1280 px and 375 px, so that the design I picked is the design that ships.

#### Acceptance Criteria

1. THE design document SHALL record the V02_Mockup at full fidelity as the applied direction in its "Applied direction" section, with the V02_Mockup's colour, font, texture, and shadow values.
2. THE Dashboard SHALL render every element listed in the Port_Map, using the component and the class names that the Port_Map gives for that element.
3. WHERE the Port_Map names a replacement for a V02_Mockup effect, THE Dashboard SHALL use that replacement.
4. THE Dashboard SHALL draw the board as cork inside a wooden frame, and each panel as a pinned paper card with a torn bottom edge, tilted by class rules at the V02_Mockup's angles.
5. THE Dashboard SHALL draw the scenario buttons as tilted sticky notes.
6. WHEN the Delegation_Graph draws a delegation link or a `lit` call edge, THE Delegation_Graph SHALL draw a solid red thread between push pins on pinned paper cards.
7. WHEN the Delegation_Graph draws a `blocked` or `changed` call edge, THE Delegation_Graph SHALL draw a dashed red thread, a red bar at the threshold, a handwritten "DENY", and the edge's label.
8. WHEN a door is marked "Not who you invited", THE Delegation_Graph SHALL draw a red "NOT WHO YOU INVITED" stamp on that door.
9. WHEN the current run has call verdicts, THE Dashboard SHALL show a sticky note that lists the step numbers of the allowed, denied, and changeling calls.
10. THE Event_Log SHALL show each verdict line as a newspaper brief with the step number, a bold "ALLOW" or "DENY" in the allow or deny colour, the product label, and the reason code.
11. THE Dashboard SHALL render purely decorative elements (cork grain, board threads, thread stubs, panel pins, torn edges, header threads) as static markup marked `aria-hidden="true"` or as CSS pseudo-elements.
12. WHILE the viewport is 1000 px wide or wider, THE Dashboard SHALL place the panels on the V02_Mockup's 12-column grid as the Port_Map gives it, with the board threads behind the cards.
13. WHILE the viewport is narrower than 1000 px, THE Dashboard SHALL stack the panels in one column in the V02_Mockup's order, hide the board threads and the board sticky note, and show a thread stub above each card after the launcher.
14. WHILE the viewport is 640 px wide or narrower, THE Dashboard SHALL use the V02_Mockup's narrow frame, card padding, and heading size, and show two sticky-note buttons per row.
15. IF a V02_Mockup focus or contrast detail falls below the ratios in the design, THEN THE design document SHALL record the changed detail and its ratio in "Accessibility deviations from v02".
16. WHEN a run is shown, THE Dashboard SHALL ring the button of that run's scenario with a red marker line.

### Requirement 12: Visual parity check

**User Story:** As the project owner, I want screenshots of the real dashboard compared side by side with the V02_Mockup, so that I know the port matches before I look myself.

#### Acceptance Criteria

1. WHEN the components and stylesheets are complete, THE Visual_Parity_Check SHALL render one Fixture_Page for each of the five fixture traces, using `renderToStaticMarkup` and the CSS from a Vite build.
2. THE Visual_Parity_Check SHALL screenshot every Fixture_Page and the V02_Mockup with a headless browser at 1280 px and at 375 px wide.
3. THE Visual_Parity_Check SHALL keep the Fixture_Pages, the built CSS, the render script, and the screenshots in `$env:TEMP` and add no file to the repository.
4. WHEN the `escalation-attempt` Fixture_Page and the V02_Mockup are compared side by side at the same width, THE Dashboard SHALL match the V02_Mockup in layout, palette, type, textures, decorations, and the look of each panel.
5. THE Task_Report of the Visual_Parity_Check SHALL list the screenshot paths and each difference found and fixed.
6. WHEN the Visual_Parity_Check edits a stylesheet or a component, THE Task_Report SHALL show that the tests of each edited component and the theme, styles, accessibility, and build tests passed after the last edit.
7. THE Visual_Parity_Check SHALL compare the static rendered state only and leave pressed, hovered, disabled, and live-updating states out of the comparison.
8. WHEN the final checkpoint reports, THE Task_Report SHALL ask the user to open the Built_Dashboard locally and compare it with the V02_Mockup.
