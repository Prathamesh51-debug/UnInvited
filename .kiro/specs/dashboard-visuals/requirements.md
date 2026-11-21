# Requirements Document

## Introduction

This spec adds the visual layer to the UnInvited dashboard (roadmap Task 10): fourteen static design mockups for the user to choose from, then a themed delegation graph, token inspector, "Not who you invited" diff view, responsive layout, accessibility tests, and a build check against the strict CSP. The theme comes from the mockup the user picks. Deploy, Kiro hooks, hardening, and bring-your-own-key mode are out of scope.

## Glossary

- **Mockup_Gallery**: The static HTML files and `index.html` in `docs/design/mockups/`.
- **Mockup_Checkpoint**: Task 1.2 of the implementation plan, which ends with the user's choice.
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
- **Study**: The room `/case/42/*`. **Cellar**: the room `/hr/*`. **Mailer_Door**: the door out of the house for `mail__*` calls.

## Requirements

### Requirement 1: Mockup gallery

**User Story:** As the project owner, I want fourteen comparable design samples before the frontend is built, so that I can pick a direction by sight.

#### Acceptance Criteria

1. THE Mockup_Gallery SHALL contain one self-contained `.html` file for each of the 14 named directions, plus an `index.html` that links every file with its name and a one-line description.
2. THE Mockup_Gallery SHALL show in every file the same six content blocks: the "UnInvited" header, a launcher with five scenario buttons, the `escalation-attempt` delegation graph, a token inspector for the third agent's invitation with three blocks, a "Not who you invited" diff panel for a `description` change, and an event log with ALLOW and DENY lines.
3. THE Mockup_Gallery SHALL use no script, external font, CDN, image file, or network request.
4. THE Mockup_Gallery SHALL give body text a contrast ratio of at least 4.5 to 1 against its background.
5. WHILE the user's system requests reduced motion, THE Mockup_Gallery SHALL show no animation.
6. WHEN the mockups are committed, THE Mockup_Checkpoint SHALL stop and ask the user for a direction before any theme or component work starts.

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
