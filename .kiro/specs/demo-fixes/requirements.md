# Requirements Document

## Introduction

A Codex-authored hardening pass left roughly 72 modified and 8 new files uncommitted on `main` (summarized in the untracked `docs/codex-defensive-audit.md`): file locks for the usage, approval, revocation, and webhook stores; concurrent keystore initialization; SSE backpressure; stdio startup cleanup; webhook lifecycle fixes; a shared hook stdin reader; setup fixes; Origin port checks; `mapStringsStrict` wiring into `guardResult`; and a narrower task-scope prefix limit. The tree is unverified: the attack suite was not run.

This spec verifies that working tree against the project's own checks, then fixes eleven separately verified bugs (B1-B8, G1-G3) found in the hosted console, the invitation-spec normalization, the approval budget reason code, and the three response guards (hidden-text, secret-scan, link-defuse). Every fix carries its own regression test. No feature work, no refactors beyond what each bug needs, and no implementation code is written as part of this spec itself — this spec only produces requirements, design, and tasks documents for later execution.

## Glossary

- **Codex_Tree**: The uncommitted working-tree changes described in `docs/codex-defensive-audit.md`, present on `main` before this spec's tasks run.
- **Verification_Suite**: `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm -r build`, `pnpm --filter @uninvited/dashboard build:console`, `pnpm test` (default run then with `FC_NUM_RUNS=200`), `pnpm attack-suite`, and `node scripts/scan-secrets.mjs`.
- **Hosted_Backend**: `createHostedBackend` in `packages/gateway/src/hosted/backend.ts`, the `ConsoleBackend` implementation used by hosted workspaces.
- **Workspace_Info**: The `WorkspaceInfo` / `HostedWorkspaceInfo` shape in `packages/gateway/src/console/types.ts`, returned by `Hosted_Backend.info()` and consumed by the dashboard.
- **Demo_Controls**: The `DemoControls` component in `apps/dashboard/src/console/hosted/GatewayPanel.tsx` that renders the Add-demo-server button or the Changeling checkbox.
- **Invitation_Spec_Module**: `packages/gateway/src/invitation-spec.ts`, the shared parser module used by the CLI and the console for invitation input.
- **Tool_Entry_Pattern**: The `TOOL_ENTRY` regular expression in `packages/authority/src/authority.ts`, which accepts only `alias__tool` (double underscore).
- **Console_Tool_Field**: Any console-facing tool identifier text field (the Invitations forms, the `tools_invalid` error message, `docs/console.md`, `docs/usage.md`) that currently shows or accepts `alias/tool` (single slash).
- **Gateway_Panel**: The `GatewayPanel` component in `apps/dashboard/src/console/hosted/GatewayPanel.tsx`.
- **Quarantine_State**: A server whose status is `identity_changed` and whose tools remain `quarantined` until re-approved in the Tools view, per `gateway-pinning` and `tool-identity`.
- **Spend_Function**: `spend()` in `packages/gateway/src/authority-check.ts`, which maps every `spendBudgets` failure (`exhausted` or `error`) to the reason code `authority_denied`.
- **Reason_Code**: One member of the `ReasonCode` union in `packages/gateway/src/decision.ts`.
- **Budget_Exhausted_Code**: The new Reason_Code `budget_exhausted`, denoting a call denied because a declared `max_calls` or `once` budget is spent, as distinct from a store error or any other authority denial.
- **Hosted_Mode**: The gateway running with `HOSTED_MODE=1`, per invariant 21, which never retains invitation token text (`keepToken` is always dropped).
- **Token_Kept_Flag**: `InvitationView.tokenKept` in `packages/gateway/src/console/types.ts`.
- **Demo_Server**: The in-process `crypt-files` server created by `createDemoUpstream()` in `apps/dashboard-server/src/hosted/demo.ts`.
- **Changeling_Flag**: The boolean passed to `createDemoUpstream().connect(changeling)`, which (today) calls `triggerDescriptionChange()` before the client connects, producing a server-level identity change rather than a tool-level field diff.
- **Checklist_Mapped_Step**: The "mapped" step in `apps/dashboard/src/console/FirstRunChecklist.tsx`, whose `done` flag is true when `perServer.some((p) => p.mapped)` (any one server has any one mapping) while its label text reads "Map a resource argument to each tool".
- **Hidden_Text_Guard**: `stripHiddenText` in `packages/core/src/hidden-text.ts`, which must strip Unicode tag characters (U+E0000-U+E007F) except inside a valid emoji tag sequence.
- **Allowed_Tag_Body**: One of the three tag-character bodies `gbeng`, `gbsct`, `gbwls` (encoded as Unicode tag characters), the only bodies the England, Scotland, and Wales flag sequences use.
- **Secret_Scan_Function**: `detectSecrets` in `packages/core/src/secret-scan.ts`, bounded by `SECRET_LIMITS` (262144 chars, 2000 nodes, depth 8).
- **Secret_Guard_Wiring**: The gateway code in `packages/gateway/src/proxy.ts` / `decision.ts` that calls `Secret_Scan_Function` and turns a finding into a `secret_in_arguments` denial.
- **Link_Defuse_Function**: `defuseLinks` in `packages/core/src/link-defuse.ts`, bounded by `MAX_CHARS` (1,048,576) and `WORK_BUDGET` (32 MiB of lookahead steps).
- **Result_Guard_Wiring**: `guardResult` in `packages/gateway/src/result-guards.ts`, which calls `Hidden_Text_Guard` and `Link_Defuse_Function` on upstream tool-result text before it reaches the caller.
- **Attack_Case_Suite**: The named cases in `packages/scenarios/src/attack/cases/*.ts`, run by `pnpm attack-suite` and reported in `docs/attack-results.md`.
- **Case_Count_Docs**: `README.md`, `docs/devpost.md`, `docs/post-drafts.md`, `docs/video-script.md`, and `docs/kiro-writeup.md`, each of which states the current Attack_Case_Suite totals (49 cases: 42 blocked, 2 allowed controls, 5 expected misses).

## Requirements

### Requirement 1: Verify the Codex working tree

**User Story:** As a maintainer, I want the uncommitted Codex hardening changes checked against the project's own build, type, test, attack-suite, and secret-scan commands, so that I know the tree is safe to build on before fixing the eleven known bugs.

#### Acceptance Criteria

1. WHEN Task 1 runs, THE Verification_Suite SHALL execute `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm -r build`, `pnpm --filter @uninvited/dashboard build:console`, `pnpm test`, `pnpm test` with `FC_NUM_RUNS=200`, `pnpm attack-suite`, and `node scripts/scan-secrets.mjs`, in that order.
2. IF any Verification_Suite command fails, THEN THE Task 1 executor SHALL rerun the failing test files alone, with no other package's tests running concurrently, to distinguish a load-dependent flake from a reproducible failure.
3. IF a Verification_Suite failure reproduces alone, THEN THE Task 1 executor SHALL apply the minimal code change needed to make the Codex_Tree pass that check, without altering the behavior the Codex_Tree's own tests assert.
4. WHEN `pnpm attack-suite` completes, THE Task 1 executor SHALL confirm every case reports its declared result and SHALL leave `docs/attack-results.md` byte-for-byte unchanged.
5. WHEN `node scripts/scan-secrets.mjs` completes, THE Task 1 executor SHALL confirm it exits 0.
6. WHEN Task 1 reviews the Codex_Tree diff, THE Task 1 executor SHALL check it against every rule in `.kiro/steering/security-invariants.md` and SHALL report any rule the diff appears to violate.
7. THE Task 1 executor SHALL NOT modify any file under `.kiro/specs/` other than `.kiro/specs/demo-fixes/`.
8. THE Task 1 executor SHALL NOT delete `docs/codex-defensive-audit.md`.
9. WHEN Task 1 completes, THE Task 1 executor SHALL report the test count for every package that `pnpm test` ran.

### Requirement 2: Correct the hosted demo-server availability signal (B1)

**User Story:** As a hosted-workspace operator, I want the Gateway view to offer "Add demo server" until I have actually added it, so that I am not stuck seeing only the Changeling checkbox.

#### Acceptance Criteria

1. THE Workspace_Info type SHALL expose two independent demo fields: `available` (the Demo_Server exists as a feature the service offers) and `present` (this workspace has added a Demo_Server instance at its own `DEMO_SERVER_URL`).
2. WHEN a workspace has not added a Demo_Server, THE Demo_Controls component SHALL render the "Add demo server" button.
3. WHEN a workspace has added a Demo_Server, THE Demo_Controls component SHALL render the Changeling checkbox instead of the "Add demo server" button.
4. THE Hosted_Backend `info()` method SHALL report `present` based on whether this workspace's stored config has a server at `DEMO_SERVER_URL`, never based on whether the service offers a Demo_Server at all.

### Requirement 3: Accept both tool-identifier forms in invitation input (B2)

**User Story:** As a console user, I want to type tool identifiers the way the Invitations forms describe them, so that my input is not silently rejected by a stricter parser.

#### Acceptance Criteria

1. WHERE a tool identifier given to the local or hosted backend uses the form `alias/tool`, THE Invitation_Spec_Module SHALL normalize it to `alias__tool` before it reaches any Tool_Entry_Pattern check.
2. THE Invitation_Spec_Module SHALL perform this normalization in exactly one shared function used by both the local backend and the Hosted_Backend.
3. WHEN a tool identifier already uses the form `alias__tool`, THE Invitation_Spec_Module SHALL leave it unchanged.
4. IF a tool identifier matches neither `alias/tool` nor `alias__tool`, THEN THE Invitation_Spec_Module SHALL reject it with the existing `tools_invalid` error.
5. THE Console_Tool_Field text in the Invitations forms and in the `tools_invalid` message SHALL describe the accepted form consistently with what Invitation_Spec_Module accepts.
6. WHERE `docs/console.md` or `docs/usage.md` documents the tool-identifier form accepted by invitation commands, THE documentation SHALL describe the same accepted forms as Invitation_Spec_Module.

### Requirement 4: Correct the quarantine recovery text (B3)

**User Story:** As a console user looking at a server flagged `identity_changed`, I want the Changeling help text to describe how quarantine actually clears, so that I do not try an action that has no effect.

#### Acceptance Criteria

1. WHEN a Demo_Server is in Quarantine_State, THE Gateway_Panel SHALL continue denying calls to its quarantined tools until they are re-approved in the Tools view, regardless of the Changeling checkbox's value.
2. THE Demo_Controls help text SHALL state that re-approving the tool in the Tools view is what ends Quarantine_State, and SHALL NOT state that turning off the Changeling checkbox returns the server to its approved state.

### Requirement 5: Fix the Changeling checkbox self-unticking in the browser (B4)

**User Story:** As a console user, I want the Changeling checkbox to stay ticked after I tick it, so that I can trust what the UI shows me about the demo server's state.

#### Acceptance Criteria

1. WHEN a user ticks the Changeling checkbox AND the backend accepts the change (`PUT /api/ws/demo/changeling {changed:true}` returns success) AND a subsequent `GET /api/ws/info` reports `hosted.demo.changed: true`, THE Demo_Controls checkbox SHALL render as ticked once its state refresh completes.
2. THE Demo_Controls component SHALL derive its checked state from the most recently loaded Workspace_Info, not from a value that can be overwritten by a stale concurrent load.
3. WHEN `onChanged` triggers a reload after a successful Changeling update, THE Gateway_Panel SHALL NOT apply a reload response that was already in flight before the update, if that response would overwrite the update's result with stale data.

### Requirement 6: Add a distinct reason code for spent call budgets (B5)

**User Story:** As a console user or integrator reading deny reasons, I want a spent call budget to say so distinctly from other authority denials, so that I can tell "you used up your calls" from "something else about the invitation was rejected."

#### Acceptance Criteria

1. THE Reason_Code union SHALL include `budget_exhausted`.
2. WHEN `spendBudgets` returns `'exhausted'`, THE Spend_Function SHALL return `budget_exhausted` instead of `authority_denied`.
3. WHEN `spendBudgets` returns `'error'`, THE Spend_Function SHALL continue returning `authority_denied`, preserving the fail-closed behavior of invariant 14 for store errors.
4. THE `deniedText` function in `packages/gateway/src/proxy.ts` SHALL render a distinct message for `budget_exhausted`.
5. THE dashboard's reason-code labels SHALL include a label for `budget_exhausted`.
6. WHERE an Attack_Case_Suite case or a gateway test asserts `authority_denied` for a call denied specifically because its budget was spent, THE Task 7 executor SHALL update that assertion to `budget_exhausted`.
7. IF updating a budget-exhaustion assertion changes `docs/attack-results.md`, THEN THE Task 7 executor SHALL regenerate that file from the suite's own output.
8. WHERE a reason-code list exists in project documentation, THE Task 7 executor SHALL add `budget_exhausted` to that list.

### Requirement 7: Hide "keep token" in hosted mode and make its message match the server (B6)

**User Story:** As a hosted-workspace user, I want the invitation form to not offer a feature hosted mode cannot honor, so that I am not told a token copy is saved when it never is.

#### Acceptance Criteria

1. WHILE the console operates in Hosted_Mode, THE invitation-creation form SHALL NOT render the "Keep this token" checkbox.
2. WHEN an invitation is created, THE confirmation message describing whether a token copy was saved SHALL be based on the created invitation's Token_Kept_Flag as returned by the backend, not on the value the user requested.
3. WHILE the console operates outside Hosted_Mode, THE invitation-creation form SHALL continue to offer the "Keep this token" checkbox.

### Requirement 8: Align the hosted Changeling deny message with the actual identity change (B7)

**User Story:** As a user triggering the demo Changeling, I want the deny message to describe what changed at the level the tool-identity design intends, so that the hosted demo is not more confusing than the local one.

#### Acceptance Criteria

1. WHEN the Task 8 executor investigates why `createDemoUpstream`'s `changeling` flag produces a server-level identity change rather than a tool-level field diff, THE Task 8 executor SHALL identify the specific code path in `apps/dashboard-server/src/hosted/demo.ts`, `packages/core/src/server-identity.ts`, or the gateway identity check that causes the difference, and SHALL record the finding referencing `.kiro/specs/tool-identity` and `.kiro/specs/gateway-pinning`.
2. IF the Task 8 investigation finds a fix that shows the tool-level field diff for the hosted Changeling case without weakening either check's detection of a real change, THEN THE Task 8 executor SHALL apply it.
3. IF no such fix exists without weakening detection, THEN THE Changeling deny message SHALL direct the user to the Tools view to see what changed, instead of implying a tool-level diff is available where it is not.

### Requirement 9: Align the first-run checklist's mapped-step text with its check (B8)

**User Story:** As a console user following the first-run checklist, I want the "mapped" step's wording to match what actually makes it check off, so that I am not misled about how much mapping I have done.

#### Acceptance Criteria

1. THE Checklist_Mapped_Step SHALL mark itself done under the same condition its displayed text describes.
2. WHERE Checklist_Mapped_Step's done condition remains "at least one tool on at least one server has a resource mapping", THE displayed text SHALL say so instead of "Map a resource argument to each tool".

### Requirement 10: Strip all non-flag Unicode tag sequences (G1)

**User Story:** As a user relying on the hidden-text guard, I want every Unicode tag-character run removed except the three real flag sequences, so that a crafted fake flag cannot smuggle instructions to the agent.

#### Acceptance Criteria

1. WHEN Hidden_Text_Guard processes a string containing a Unicode tag-character run (U+E0020-U+E007E) between U+1F3F4 and a terminating U+E007F, THE Hidden_Text_Guard SHALL keep that run only if its decoded body is exactly one of the Allowed_Tag_Body values.
2. IF a tag-character run's decoded body is not an Allowed_Tag_Body value, THEN THE Hidden_Text_Guard SHALL strip that run, regardless of whether it is syntactically well-formed (starts after U+1F3F4 and ends with U+E007F).
3. THE Hidden_Text_Guard SHALL continue stripping every tag character outside of a valid, allowed flag sequence, unchanged from its current behavior for malformed or unterminated runs.
4. WHEN Hidden_Text_Guard processes a string containing the England, Scotland, or Wales flag sequence, THE Hidden_Text_Guard SHALL leave that sequence unchanged.

### Requirement 11: Fail closed when the secret scan hits its limits (G2)

**User Story:** As a user relying on the secret guard, I want a call denied when the scanner cannot finish checking its arguments, so that padding or deep nesting cannot smuggle a secret past a partial scan.

#### Acceptance Criteria

1. WHILE the secret guard is enabled for a call, IF Secret_Scan_Function stops scanning because it reached `SECRET_LIMITS.chars`, `SECRET_LIMITS.nodes`, or `SECRET_LIMITS.depth` before completing its traversal of the call's arguments, THEN THE Secret_Guard_Wiring SHALL deny the call with `secret_in_arguments`.
2. THE Secret_Guard_Wiring SHALL distinguish "scan completed and found nothing" from "scan stopped at a limit" when deciding whether to deny for this reason.
3. THE Secret_Scan_Function SHALL continue to run in time linear in the size of its bounded input.
4. WHILE the secret guard is disabled, THE Secret_Guard_Wiring SHALL NOT deny a call because Secret_Scan_Function would have stopped at a limit.

### Requirement 12: Fail closed when link defusing cannot finish (G3)

**User Story:** As a user relying on the link guard, I want a result denied rather than partially cleaned when it is too large or too complex for the defuser to finish, so that an image link cannot reach me by hiding past the processed portion.

#### Acceptance Criteria

1. WHILE the link guard is enabled, IF the text passed to Link_Defuse_Function exceeds `MAX_CHARS`, THEN THE Result_Guard_Wiring SHALL deny the result instead of returning text with only its first `MAX_CHARS` characters defused.
2. WHILE the link guard is enabled, IF Link_Defuse_Function's work budget is exhausted before the scan of the processed portion completes, THEN THE Result_Guard_Wiring SHALL deny the result instead of returning partially defused text.
3. WHILE the link guard is disabled, THE Result_Guard_Wiring SHALL NOT deny a result because of Link_Defuse_Function's size or work limits.
4. THE Link_Defuse_Function SHALL continue to run in time linear in the size of the text it processes.

### Requirement 13: Add attack cases for the three response-guard fixes and update published counts

**User Story:** As a maintainer, I want the three guard fixes each covered by a blocked attack case, and every document that states the suite's totals updated together, so that the published numbers stay accurate.

#### Acceptance Criteria

1. WHEN the Task 10 executor fixes the Hidden_Text_Guard (Requirement 10), THE Task 10 executor SHALL add one blocked attack case in `packages/scenarios/src/attack/cases/response-guards.ts` exercising a non-flag tag sequence.
2. WHEN the Task 11 executor fixes the Secret_Guard_Wiring (Requirement 11), THE Task 11 executor SHALL add one blocked attack case in `packages/scenarios/src/attack/cases/response-guards.ts` exercising a scan that hits a Secret_Scan_Function limit.
3. WHEN the Task 12 executor fixes the Result_Guard_Wiring (Requirement 12), THE Task 12 executor SHALL add one blocked attack case in `packages/scenarios/src/attack/cases/response-guards.ts` exercising a result that exceeds `MAX_CHARS` or the work budget.
4. WHEN new attack cases change the Attack_Case_Suite's totals, THE Task 13 executor SHALL update the stated counts in every Case_Count_Docs file to match the suite's own output.
5. THE README.md file SHALL keep a sentence matching the pattern `attack suite runs \d+ named cases`.
6. WHEN Case_Count_Docs counts change, THE Task 13 executor SHALL regenerate `docs/attack-results.md` from the suite's own output.
7. THE Task 13 executor SHALL add `demo-fixes` to the spec list in `docs/kiro-writeup.md`, citing only commit hashes reachable from `main`.

### Requirement 14: Keep every change within existing project boundaries

**User Story:** As the project owner, I want every fix in this spec to respect the project's existing security and documentation boundaries, so that fixing these bugs does not create new ones.

#### Acceptance Criteria

1. THE Task executors SHALL preserve every rule in `.kiro/steering/security-invariants.md` while making every fix in this spec.
2. WHERE a check in this spec's requirements cannot determine an outcome with confidence, THE affected code path SHALL deny the call rather than allow it.
3. THE Task executors SHALL NOT add a new console view, page, or route as part of any fix in this spec.
4. THE Task executors SHALL NOT add a new file under `docs/` as part of any fix in this spec.
5. THE Task executors SHALL NOT write a literal PEM header or a real-looking private key or token into any file; test secrets SHALL be constructed at test run time instead.
6. THE Task executors SHALL follow the TypeScript, ESM, and testing conventions in `.kiro/steering/tech.md` and `.kiro/steering/testing.md` for every file touched.
7. WHEN the final task runs, THE final task executor SHALL repeat every Verification_Suite command from Requirement 1 and SHALL additionally run `node scripts/smoke.mjs` against a locally started hosted server.
</text>
