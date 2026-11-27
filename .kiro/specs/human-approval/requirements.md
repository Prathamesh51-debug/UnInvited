# Requirements Document

## Introduction

A workspace can mark tools, or tool and resource patterns, as requiring approval. A call that passes the identity check and the authority check and matches a rule is held until a person allows or denies it in the console; everything else is denied. Design: `design.md`. Assumptions: client wait limits (Kiro included) are unverified, so a short hold pairs with a single-use grant; local mode shares an approvals directory between `serve` and `ui`; the approver is authenticated by the existing console session or workspace key; hosted pending requests live in memory only; rules are read on each matching decision.

## Glossary

- **Approval_Gate**: the gateway component that holds, releases, or denies a call after both checks allow it.
- **Approval_Rule**: a tool pattern (`alias/tool` or `alias/*`), an optional resource prefix, and an optional preview flag.
- **Approval_Settings**: the rules plus `holdMs`, `graceMs`, and `maxPending`.
- **Pending_Request**: a held or lapsed call awaiting a decision, with a random id.
- **Approval_Store**: the per-workspace or per-console store of requests and decisions.
- **Approval_Grant**: the single-use permission an Allow creates for the next call with the same Request_Key.
- **Request_Key**: alias, tool, fingerprint, resource, and a keyed digest of the canonical arguments.
- **Hold_Limit** and **Grace_Limit**: `holdMs` (longest hold) and `graceMs` (how long a lapsed request stays decidable).
- **Console_API**, **Approvals_Port**: the console routes and the backend member behind them.
- **Settings_Parser**, **Settings_Printer**: read and write Approval_Settings as JSON.
- **Gateway**, **Gateway_Event**, **Audit_Log**, **Workspace**, **Invitation**: as in `product.md` and earlier specs.

## Requirements

### Requirement 1: Approval rules

**User Story:** As a workspace owner, I want to mark tools or tool and resource patterns as requiring approval, so that sensitive calls need my consent.

#### Acceptance Criteria

1. THE Settings_Parser SHALL read Approval_Settings from the `approvals` section of `uninvited.config.json` and from the stored config of a hosted Workspace.
2. IF Approval_Settings contain an unknown key, a NUL character, a malformed tool pattern, a resource prefix that is not an absolute normalized path, more than 50 rules, or a number outside its bounds, THEN THE Settings_Parser SHALL reject them with a closed error code.
3. WHERE a field is omitted, THE Settings_Parser SHALL use `holdMs` 15000, `graceMs` 60000, and `maxPending` 20.
4. WHEN a call matches a rule by tool pattern and, if present, by resource prefix on whole path segments, THE Approval_Gate SHALL treat the call as requiring approval.
5. IF the Approval_Gate cannot determine the resource of a call that a rule with a resource prefix could match, THEN THE Approval_Gate SHALL treat the call as requiring approval.
6. WHEN the Console_API receives valid Approval_Settings, THE Approvals_Port SHALL store them, and THE Approval_Gate SHALL apply them to the next call without a gateway restart.

### Requirement 2: Holding a call

**User Story:** As a workspace owner, I want a matching call held before it reaches the server, so that nothing runs without my decision.

#### Acceptance Criteria

1. WHEN both checks allow a call that requires approval, THE Approval_Gate SHALL create a Pending_Request and hold the call.
2. WHILE a call is held, THE Gateway SHALL forward nothing to the upstream server for that call.
3. WHEN a call is held, THE Gateway SHALL emit one Gateway_Event of kind `approval_requested`.
4. WHEN a call does not require approval, THE Approval_Gate SHALL add no wait to the call.
5. WHILE a call is held, THE Gateway SHALL spend no Invitation budget for that call.

### Requirement 3: Pending request content

**User Story:** As an approver, I want to see what is asked without exposing secrets, so that I can decide safely.

#### Acceptance Criteria

1. THE Pending_Request SHALL contain an id, the alias, the tool, the normalized resource cut to 256 characters, and the argument names, and no argument values.
2. WHERE the matching rule sets `preview`, THE Pending_Request SHALL also contain a redacted preview of at most 16 arguments: the first 4 characters and length of a string, only the length of a token-like or long encoded string.
3. THE Console_API SHALL return the resource and the preview only in the approvals list response for the authenticated Workspace.
4. THE Approval_Gate SHALL draw each request id as 128 bits from a cryptographic source.

### Requirement 4: Decisions and single use

**User Story:** As an approver, I want Allow once to release exactly one call, so that an approval cannot be reused.

#### Acceptance Criteria

1. WHEN an authenticated approver records Allow for a held or lapsed request, THE Approval_Store SHALL create one Approval_Grant bound to that id and Request_Key.
2. WHEN a call whose Request_Key has a grant reaches the Approval_Gate, THE Approval_Gate SHALL consume the grant and release that one call.
3. WHEN a grant is consumed, THE Approval_Gate SHALL make the grant unavailable to every later call.
4. IF a decision already exists for an id, THEN THE Approval_Store SHALL answer a second decision with `already_decided` and keep the first decision.
5. WHEN an approver records Deny, THE Approval_Gate SHALL deny the held call with reason `approval_denied` and remove the request.
6. IF a call differs from a request in alias, tool, fingerprint, resource, or arguments, THEN THE Approval_Gate SHALL NOT use that request's grant for the call.

### Requirement 5: Default deny

**User Story:** As a workspace owner, I want every unanswered or interrupted hold to end in a deny, so that silence never allows a call.

#### Acceptance Criteria

1. WHEN the Hold_Limit passes with no decision, THE Approval_Gate SHALL deny the call with reason `approval_timeout` and keep the request lapsed until the Grace_Limit passes.
2. WHEN the Gateway closes, restarts, or is rebuilt, THE Approval_Gate SHALL deny every held call with reason `approval_unavailable` and clear its requests and grants.
3. WHEN the connection of a held call closes, THE Approval_Gate SHALL stop holding the call and record reason `approval_aborted`.
4. IF the Approval_Store or the rules source fails, THEN THE Approval_Gate SHALL deny the call with reason `approval_unavailable`.
5. WHEN the Grace_Limit passes for a lapsed request, THE Approval_Store SHALL answer a decision for that id with `not_found` and discard its grant.

### Requirement 6: Bounded queue

**User Story:** As an operator, I want a bounded queue, so that a runaway agent cannot exhaust memory or bury the approver.

#### Acceptance Criteria

1. IF the count of held and lapsed requests equals `maxPending`, THEN THE Approval_Gate SHALL deny a new matching call with reason `approval_queue_full` and create no request.
2. WHEN a call with the Request_Key of a lapsed request arrives, THE Approval_Gate SHALL reuse that request.

### Requirement 7: Authentication and isolation

**User Story:** As a workspace owner, I want only my authenticated console to decide my requests, so that no other user or workspace can release my calls.

#### Acceptance Criteria

1. THE Console_API SHALL require the console session bearer, or the Workspace key for a hosted Workspace, on every approvals route, and SHALL authenticate no approvals route by cookie.
2. IF a request authenticated as Workspace A names the id of a request of Workspace B, THEN THE Console_API SHALL answer `not_found` and leave that request unchanged.
3. IF the Approval_Store receives a decision whose scope differs from the scope of the record, THEN THE Approval_Store SHALL answer `not_found`.

### Requirement 8: Approval never widens authority

**User Story:** As a security reviewer, I want approval to be a gate that can only subtract, so that consent cannot override a denied check.

#### Acceptance Criteria

1. IF the identity check or the authority check denies a call, THEN THE Approval_Gate SHALL create no request for the call.
2. WHEN the Approval_Gate releases a call, THE Gateway SHALL list the tool again, read a fresh lock, and run both checks again before forwarding.
3. IF the second run denies the call or finds a fingerprint different from the held one, THEN THE Gateway SHALL deny the call and forward nothing.

### Requirement 9: Transports and hosted mode

**User Story:** As a user, I want approval on every transport, so that none bypasses it.

#### Acceptance Criteria

1. THE Approval_Gate SHALL apply the same decisions to calls received over stdio and over `POST /mcp`.
2. WHERE hosted mode is enabled, THE Hosted_Backend SHALL keep a separate Approval_Store, Approval_Settings, and queue bound for each Workspace.
3. WHEN a hosted Workspace expires or is deleted, THE Workspace_Store SHALL remove its Approval_Settings and THE Gateway SHALL clear its requests.

### Requirement 10: Audit and events

**User Story:** As an auditor, I want holds and decisions on record without secrets, so that I can review them.

#### Acceptance Criteria

1. WHEN a request is created, a decision is recorded, or the Approval_Gate releases or denies a call, THE Gateway SHALL append one Audit_Log line of kind `approval` with the request id, state, and reason code.
2. WHEN the Gateway forwards a released call, THE Gateway SHALL include the request id in the `call` Audit_Log line.
3. THE Gateway SHALL emit events of kinds `approval_requested`, `approval_allowed`, and `approval_denied` with the five existing Gateway_Event fields only.
4. THE Audit_Log, the Gateway_Events, and the MCP deny text SHALL contain no argument value and no Invitation text.
5. WHEN the console records a decision, THE Approvals_Port SHALL append the audit line for that decision.

### Requirement 11: Console

**User Story:** As an approver, I want a console view of requests and rules, so that I can decide and configure without editing files.

#### Acceptance Criteria

1. WHEN the Approvals view is open, THE Console SHALL list pending requests and refresh the list every 2 seconds and on any `approval_` event.
2. WHEN the approver activates Allow once or Deny, THE Console SHALL send one decision for that id and show the result.
3. THE Console SHALL provide a rules editor that reads and writes Approval_Settings through the Console_API.
4. THE Console SHALL meet the axe checks applied to the other console views.

### Requirement 12: Waiting clients

**User Story:** As an agent user, I want a clear answer when my client stops waiting, so that I know to approve and retry.

#### Acceptance Criteria

1. WHEN a held call reaches the Hold_Limit, THE Gateway SHALL return an error result naming the alias, tool, and request id and telling the user to allow the request and retry.
2. WHEN a lapsed request has a grant, THE Approval_Gate SHALL release the next identical call without a new hold.

### Requirement 13: Settings round trip

**User Story:** As a maintainer, I want settings that survive parse and print unchanged, so that console edits never corrupt the config.

#### Acceptance Criteria

1. THE Settings_Printer SHALL write Approval_Settings as JSON that the Settings_Parser reads.
2. FOR ALL valid Approval_Settings, parsing then printing then parsing SHALL produce equal settings (round-trip property).
3. WHEN the console writes settings to `uninvited.config.json`, THE Approvals_Port SHALL leave every other config key unchanged.
