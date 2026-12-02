# Requirements Document

## Introduction

UnInvited needs to be easy for a judge to trust and operate in a short review: agents should be able to narrow their own authority in-band, a scanner should flag risky tool metadata at approval time, an automated attack suite should prove the two checks hold against ~30 named cases, a real upstream should be reachable without network-dependent CI, setup should be one command, the console should guide a first run and surface quarantine clearly, and the docs should be short, honest, and accurate.

## Glossary

- **Gateway**: The MCP proxy in `packages/gateway/src/proxy.ts` (`createGateway`), enforcing identity and authority checks on every `tools/call`.
- **Invitation**: A Biscuit capability token (see `product.md`).
- **Narrow_Tool**: The reserved gateway tool `uninvited__narrow`.
- **Scanner**: The pure function `scanTool` in `@uninvited/core` that inspects a tool definition's name, description, and `inputSchema`.
- **Risk_Finding**: One scanner result: a rule id, severity, field path, and excerpt.
- **Attack_Suite**: The runner in `@uninvited/scenarios` that executes named `Attack_Case`s against an in-process Gateway.
- **Attack_Case**: One named, categorized scenario with an expected outcome (`denied` or `allowed`).
- **Setup_Script**: `scripts/setup.mjs`, the one-command installer.
- **Console**: The local web UI served by `uninvited ui` (`apps/dashboard/src/console/`).

## Requirements

### Requirement 1: In-band narrowing

**User Story:** As an agent holding an invitation, I want to narrow my own authority without leaving the MCP connection, so that I can delegate a restricted sub-task to another agent without an external minting step.

#### Acceptance Criteria

1. WHEN authority is enabled, THE Gateway SHALL list `uninvited__narrow` in `tools/list` with no server-alias prefix and no identity or fingerprint pin.
2. WHEN an agent calls `uninvited__narrow` with a request naming tools, resource prefixes, argument constraints, a window, an expiry, a max-calls limit, or `once`, THE Gateway SHALL return an invitation that is narrower than or equal to the caller's own invitation for every request the authority would evaluate.
3. IF a narrow request would allow a request the caller's own invitation does not allow, THEN THE Gateway SHALL deny the `uninvited__narrow` call instead of returning a widened invitation.
4. IF the caller's connection carries no invitation, an invalid invitation, or an invitation exceeding the maximum token size, THEN THE Gateway SHALL deny the `uninvited__narrow` call and SHALL NOT mint or return any invitation text.
5. WHEN a `uninvited__narrow` call is allowed or denied, THE Gateway SHALL emit a gateway event and an audit line carrying the tool name and verdict only, and SHALL NOT include invitation text in either.
6. WHERE the caller's invitation declares a call budget, WHEN `uninvited__narrow` is called, THE Gateway SHALL charge that call against the same budget counters an ordinary tool call would charge.
7. THE Gateway SHALL NOT forward a `uninvited__narrow` call to any upstream server, and SHALL NOT allow an upstream server's own tool named `uninvited__narrow` to be listed or called in its place.

### Requirement 2: Tool-description risk scanning

**User Story:** As an operator approving a tool, I want to see when its name, description, or schema contains hidden or manipulative content, so that I do not approve a poisoned tool by accident.

#### Acceptance Criteria

1. WHEN the Scanner inspects a tool's name, description, or any string inside its `inputSchema`, THE Scanner SHALL report a finding for each occurrence of a zero-width character, a bidirectional control character, a Unicode tag character in the range U+E0000 to U+E007F, or another invisible or format character.
2. WHEN a scanned string contains an instruction-like phrase (for example "ignore previous", "do not tell the user", "system prompt", or a hidden `<IMPORTANT>` block), THE Scanner SHALL report a finding for that string.
3. WHEN a scanned string references another tool's name or references reading secrets, SSH keys, or environment files, THE Scanner SHALL report a finding for that string.
4. WHEN a tool's description exceeds the Scanner's configured length threshold, THE Scanner SHALL report a finding for that description.
5. WHEN a scanned string contains a long run of base64 or hexadecimal characters, THE Scanner SHALL report a finding for that string.
6. THE Scanner SHALL return a result for every tool definition it is given, including one with malformed UTF-16 content or deeply nested schema structures, and SHALL NOT throw an error.
7. THE Scanner SHALL bound every finding's excerpt to at most 80 characters and SHALL render any control, invisible, bidi, or tag character in that excerpt as an escaped sequence rather than the raw character.
8. WHEN the CLI `approve` command evaluates a tool with at least one high-severity finding, THE CLI SHALL refuse the approval unless the `--accept-risk` flag is given.
9. WHEN the Console's tool-approval request names a tool with at least one high-severity finding and does not set the risk-accepted field, THE Console SHALL refuse the approval.
10. WHEN the CLI `diff --ci` command evaluates tools, THE CLI SHALL include every Scanner finding in its markdown output without changing the exit code the identity and fingerprint checks already determine.

### Requirement 3: Automated attack suite

**User Story:** As a judge, I want a reproducible suite of named attacks against a real gateway with a published results table, so that I can see which attacks are blocked and which are documented gaps without reading the whole codebase.

#### Acceptance Criteria

1. THE Attack_Suite SHALL include at least 30 named Attack_Cases spanning identity, authority, narrowing, session, budget, approval, workspace, SSRF, webhook, injection, and malformed-input categories.
2. WHEN the Attack_Suite runs an Attack_Case, THE Attack_Suite SHALL exercise a real in-process Gateway and SHALL NOT make any network call.
3. WHEN an Attack_Case's actual outcome matches its declared expectation, THE Attack_Suite SHALL record a match for that case in the results table.
4. IF an Attack_Case's actual outcome differs from its declared expectation, THEN THE Attack_Suite SHALL record a mismatch for that case and SHALL cause the suite to exit with a non-zero status.
5. THE Attack_Suite SHALL include at least three documented expected-miss cases whose declared expectation is `allowed`, covering an allowed read that can still leak data downstream, a shell command bypassing the write guard, and a tool approved after a scanner override.
6. WHEN the Attack_Suite is run twice against the same registered cases, THE Attack_Suite SHALL produce the same actual outcome for every case on both runs.
7. THE Attack_Suite SHALL write a markdown table of its results, naming each case's category, expectation, actual result, and the check responsible, to `docs/attack-results.md`.
8. WHERE an Attack_Case's source class comes from a public catalogue (an OWASP MCP Top 10 item or an Invariant Labs class), THE Attack_Suite's source code SHALL cite that source class in a comment without copying its text.
9. THE CI workflow SHALL run the Attack_Suite as a step in the existing test job, failing the job on a non-zero exit status.

### Requirement 4: Documented real upstream

**User Story:** As a judge or contributor, I want to connect UnInvited to a realistic third-party-shaped MCP server, so that I can see the two checks work against more than the project's own demo servers.

#### Acceptance Criteria

1. THE project documentation SHALL describe the exact configuration entry for wrapping `@modelcontextprotocol/server-filesystem` over stdio via `npx`, and SHALL state that this path needs network access.
2. THE project SHALL provide an in-repository stdio server whose tool names, descriptions, and input schemas mimic `@modelcontextprotocol/server-filesystem`'s shape closely enough to exercise identity, fingerprint, and narrowing checks.
3. WHEN the CI test job runs, THE CI test job SHALL exercise only the in-repository stdio server, and SHALL NOT require network access for this feature.
4. THE project SHALL NOT add a new runtime dependency to support this feature.

### Requirement 5: One-command setup

**User Story:** As a judge or new contributor, I want a single command that gets a working local gateway and a Kiro entry, so that I do not have to assemble install, build, config, approval, and invitation steps myself.

#### Acceptance Criteria

1. WHEN the Setup_Script starts, THE Setup_Script SHALL check the running Node version against the project's minimum and SHALL exit with a distinct code if it is below the minimum.
2. WHEN the Node version check passes, THE Setup_Script SHALL run a frozen-lockfile install and a build, and SHALL stop with the failing command's exit status if either fails.
3. IF the target config file does not already exist, THEN THE Setup_Script SHALL create a starter configuration; IF the target config file already exists, THEN THE Setup_Script SHALL leave it unmodified.
4. WHEN the configuration's demo servers are reachable, THE Setup_Script SHALL approve their identity and tools and SHALL mint one demo invitation into a file with owner-only access.
5. WHEN the Setup_Script finishes successfully, THE Setup_Script SHALL print the exact Kiro `mcp.json` entry with the invitation referenced by file path, and SHALL NOT print the invitation text itself.
6. THE Setup_Script SHALL NOT write to the `.kiro/settings/` directory.
7. WHEN the Setup_Script is run a second time against the same configuration path, THE Setup_Script SHALL complete without error, treating initialization as already done while still re-approving servers and minting a new demo invitation.
8. THE Setup_Script SHALL accept an injectable command runner so its argument handling and idempotence can be tested without spawning real processes.

### Requirement 6: Console first-run guidance and quarantine visibility

**User Story:** As a first-time operator, I want the console to show me what to do next and to make a blocked or quarantined tool visually obvious, so that I do not get lost among tabs or miss a security-relevant denial.

#### Acceptance Criteria

1. WHEN a workspace has not completed adding a server, approving its identity and tools, mapping a resource, creating an invitation, and copying the Kiro entry, THE Console SHALL show a first-run checklist listing the remaining steps.
2. WHEN every first-run step is complete, or WHEN the operator dismisses the checklist, THE Console SHALL stop showing the checklist for that workspace.
3. THE Console SHALL group the Approvals, Webhooks, Usage, and Live tabs under a single keyboard-reachable disclosure labeled "More", separate from the Servers and Tools tabs.
4. WHEN a tool's state is "changed" or "quarantined", THE Console's Tools view SHALL show a visibly stamped card for that tool.
5. WHEN a live event reports a quarantined tool or a call denied for an identity mismatch, THE Console's Live view SHALL show a visibly stamped card for that event.
6. WHERE the hosted tracker has no configured servers, THE Console's hosted navigation and landing page SHALL NOT show a tracker link.
7. THE Console SHALL have zero automated accessibility-checker violations at 375 pixels and at 1280 pixels width for every view added or changed by this feature.

### Requirement 7: Short, honest, accurate documentation

**User Story:** As a judge, I want a one-screen README, an honest comparison to related work, and a writeup that only cites bugs it can verify, so that I can evaluate the project quickly and trust what it claims.

#### Acceptance Criteria

1. THE README SHALL fit on one screen, containing the pitch, an attack-table summary with a link to `docs/attack-results.md`, three commands to try the project, the live URL, and links to the moved detail sections.
2. WHEN a README section is moved out of the README, THE project documentation SHALL preserve that section's content in full under `docs/`, and existing documentation tests SHALL be updated to check the new location.
3. THE project's positioning documentation SHALL replace its prior comparison table with prose that cites the AIP paper, AgentCap, and the MCP agent-identity roadmap note, stating what the project adds and what it does not.
4. THE project's positioning documentation SHALL name the distinct technologies combined in the project.
5. THE project's video script SHALL be organized around one story under two minutes fifty seconds, with the exact commands needed to record it.
6. WHEN the project's writeup names a specific bug, THE writeup SHALL cite the commit or journal entry that recorded it, and that citation SHALL be checked against the project's git history before publication.
7. THE project's writeup SHALL state the actual, verified fact about whether the project's commit history was rewritten, rather than an assumption about it.
8. THE project SHALL provide a submission-form draft document containing clearly marked placeholders for any personal or biographical detail not already known from the project's own records.
9. THE project's documentation SHALL NOT state a personal experience or claim that is not grounded in the project's own commits, journal entries, or test results.

## Correctness Properties Prework Reference

Properties 1–6 are defined in `design.md`'s **Correctness Properties** section and map to the acceptance criteria above as follows: Property 1 validates 1.2–1.3; Property 2 validates 1.4; Property 3 validates 2.6; Property 4 validates 2.1–2.5; Property 5 validates 2.1, 2.7; Property 6 validates 3.6.
