# Requirements Document

## Introduction

`uninvited ui` starts a loopback-only web console for upstream servers, tool approvals, invitations (Biscuit tokens), the Kiro entry, audit history and live events, and budget usage. Every route calls a `ConsoleBackend` interface that wraps existing gateway and authority functions. This spec ships `LocalBackend`; later steps add other backends and reuse the API and UI. Design: `design.md`.

Assumptions:

- A1: The console runs on the same machine, as the same user, as the gateway, config, and key directory.
- A2: Config edits reach a running gateway after it restarts. Lock, revocation, and usage files are read on use.
- A3: The console writes only `env:NAME` header values, so no literal credential enters the config.
- A4: The browser keeps the session in `sessionStorage` (tab scope, never sent automatically).
- A5: The optional Token_File relies on owner-only file mode where available; the UI states the limit on Windows.

## Glossary

- **Console_Server**: the `node:http` server started by `uninvited ui`, bound to `127.0.0.1`.
- **Console_UI**: the React page the Console_Server serves.
- **ConsoleBackend**: the interface every API route calls; it hides where state lives.
- **Local_Backend**: the ConsoleBackend over the config file, lockfile, key directory, stores, and audit log.
- **Console_Secret**: a random single-use value printed once in the URL fragment.
- **Console_Session**: a random bearer value held in Console_Server memory.
- **Gateway** and **Authority_Package**: `@uninvited/gateway` and `@uninvited/authority`.
- **Invitation**: a serialized Biscuit token. **Revocation_Id**: the 128-hex id of one token block.
- **Invitation_Registry**: the Local_Backend's secret-free record of issued invitations.
- **Token_File**: the optional owner-only file of invitation text the user chose to keep.
- **Upstream_Policy**: the existing remote-URL check.
- **Creation_Response**: the one response that returns the text of a newly minted or narrowed invitation.

## Requirements

### Requirement 1: Start on loopback only

**User Story:** As a developer, I want one command that starts a local console, so that I can manage the gateway without exposing it.

#### Acceptance Criteria

1. WHEN `uninvited ui [--config <path>] [--port <n>]` runs, THE Console_Server SHALL bind `127.0.0.1` and print exactly one stdout line with the address and the one-time URL.
2. WHEN `--host` or any argument besides `--config` and `--port` is given, THE `ui` command SHALL exit 2 with one stderr line and SHALL NOT bind a port.
3. THE Console_Server SHALL NOT read `HOST` or `ALLOWED_HOSTS`.
4. THE `ui` command SHALL NOT open a browser.
5. IF the config cannot be loaded, THEN THE `ui` command SHALL exit 2 with one stderr line that omits file contents.

### Requirement 2: Console secret and session

**User Story:** As a developer, I want the console to prove the browser holds the URL I was shown, so that other local processes and web pages cannot drive it.

#### Acceptance Criteria

1. THE Console_Server SHALL generate the Console_Secret from 32 random bytes and print it once, in the URL fragment.
2. WHEN `POST /api/session` carries the unused Console_Secret, THE Console_Server SHALL return a new Console_Session and mark the secret used.
3. THE Console_Server SHALL compare secrets and sessions in constant time over fixed-length digests.
4. IF a secret is wrong or used, THEN THE Console_Server SHALL return 401 and count the failure; after 10 failures THE Console_Server SHALL return 429 for every exchange until restart.
5. THE Console_Server SHALL keep at most 8 Console_Sessions and evict the oldest.
6. WHEN any route other than `POST /api/session` lacks a valid `Authorization: Bearer` Console_Session, THE Console_Server SHALL return 401 without calling the ConsoleBackend.
7. THE Console_Server SHALL NOT set or read cookies.

### Requirement 3: Request guarding

**User Story:** As a developer, I want every request checked against DNS rebinding and cross-site calls, so that a web page cannot reach the console.

#### Acceptance Criteria

1. THE Console_Server SHALL accept a Host header only when its hostname is `127.0.0.1`, `localhost`, or `[::1]` and its port equals the bound port.
2. WHEN a request carries an Origin header, THE Console_Server SHALL accept it only when it is `http://` plus an accepted Host.
3. IF the Host or Origin check fails, THEN THE Console_Server SHALL return 403 before reading the body, authenticating, or looking up a static file.
4. WHEN a mutating request lacks `Content-Type: application/json`, THE Console_Server SHALL return 415.
5. THE Console_Server SHALL return 413 for bodies over 64 KiB and allow at most 4 open live streams.
6. THE Console_Server SHALL send the dashboard server's Content-Security-Policy and `X-Content-Type-Options: nosniff` on every response, and `Cache-Control: no-store` on API responses.
7. WHEN a static path resolves outside the asset directory, THE Console_Server SHALL return 404.

### Requirement 4: ConsoleBackend interface

**User Story:** As a maintainer, I want the API and UI to depend on one interface, so that hosted mode adds an implementation without changing them.

#### Acceptance Criteria

1. THE Console_Server SHALL read and change state only through ConsoleBackend methods.
2. THE ConsoleBackend data types SHALL contain no file paths except one display label.
3. THE Local_Backend SHALL call existing Gateway and Authority_Package functions and SHALL NOT duplicate their rules.
4. THE Console_UI SHALL import only the ConsoleBackend data types.

### Requirement 5: Servers

**User Story:** As a developer, I want to see and edit my upstream servers, so that I do not hand-edit JSON.

#### Acceptance Criteria

1. WHEN servers are listed, THE Local_Backend SHALL return alias, transport, display target, header names (never values), and a status of `connected`, `unreachable`, `policy_denied`, or `identity_changed`.
2. WHEN an http upstream is added, THE Local_Backend SHALL validate the URL with Upstream_Policy and the result with `parseConfig` before writing the config atomically.
3. IF an added header value does not match `env:NAME`, THEN THE Local_Backend SHALL reject it with `header_not_env`.
4. WHEN a server is removed, THE Local_Backend SHALL drop its `resources` entry and leave its lockfile entry unchanged.
5. WHEN a stdio upstream is proposed, THE Local_Backend SHALL return the full command, arguments, and working directory and SHALL NOT change the config.
6. WHEN a proposal is confirmed with its exact command line text, THE Local_Backend SHALL write the config atomically; IF the text differs or the proposal is unknown or used, THEN THE Local_Backend SHALL reject it and leave the config unchanged.
7. WHEN a stdio upstream is being added, THE Console_UI SHALL state that the command runs on this machine with the user's rights before the user can confirm.
8. THE Local_Backend SHALL start a stdio upstream only on an explicit refresh or tool listing for an alias with an approved identity.

### Requirement 6: Tools and approval

**User Story:** As a developer, I want to review what changed in a tool before approving it, so that "Not who you invited" is a decision made with the facts.

#### Acceptance Criteria

1. WHEN tools are listed, THE Local_Backend SHALL return name, current fingerprint, pinned fingerprint, and a state: `approved` (match), `new` (no approved pin), `changed` (approved pin, different fingerprint), or `quarantined` (quarantined pin or unapproved identity).
2. WHEN a `changed` or `quarantined` tool is shown, THE Console_UI SHALL show the pinned and current fields side by side using the dashboard diff table.
3. WHEN a tool is approved, THE Local_Backend SHALL require the fingerprint the user saw, re-read the tool, and call `writeLockAtomic` only if the current fingerprint equals it.
4. IF the current fingerprint differs from the supplied one, THEN THE Local_Backend SHALL return `changed_since_viewed` and write nothing.
5. WHEN an identity is approved, THE Local_Backend SHALL require the identity id the user saw and approve it with no tools.
6. WHEN tools are approved through the Local_Backend, THE Gateway SHALL forward calls only to approved tools whose current fingerprint equals the approved one.
7. IF a server identity is not approved, THEN THE Local_Backend SHALL refuse tool approval with `identity_not_approved`.

### Requirement 7: Invitations

**User Story:** As a developer, I want to mint, narrow, list, and revoke invitations in the console, so that I do not hand-type CLI flags.

#### Acceptance Criteria

1. WHEN an invitation is created, THE Local_Backend SHALL build it with the same shared function and validators as the `invite` CLI command, accepting tools, prefixes, an expiry duration, `arg`/`arg-suffix` constraints, a UTC range, `maxCalls` or `once`, a session, and fingerprints.
2. FOR ALL inputs both paths accept, an invitation created through the Local_Backend and one from the `invite` CLI command SHALL give the same Verdict for every generated call.
3. WHEN an invitation is narrowed, THE Local_Backend SHALL use the same function as the `narrow` CLI command; FOR ALL narrowed invitations, a call the child allows SHALL be allowed by the parent.
4. IF an input is invalid, THEN THE Local_Backend SHALL return the error code and create no registry entry.
5. THE Console_Server SHALL return invitation text only in the Creation_Response.
6. WHEN an invitation is revoked, THE Local_Backend SHALL append its last Revocation_Id to the Gateway's revocation store, and the status of it and of every registered descendant SHALL read `revoked`.
7. THE Local_Backend SHALL NOT return, log, or write the root private key outside the key directory.
8. IF the root key cannot be loaded, THEN THE Local_Backend SHALL return `key_unavailable` without key text.

### Requirement 8: Invitation registry

**User Story:** As a developer, I want a list of what I issued without tokens being stored, so that I can audit and revoke.

#### Acceptance Criteria

1. WHEN an invitation is created or narrowed, THE Local_Backend SHALL record its id, label, creation instant, expiry, tools, prefixes, rule summary, parent id, Revocation_Ids, and declared budgets.
2. THE Invitation_Registry SHALL NOT contain invitation text.
3. WHERE the user selects "keep this token", THE Local_Backend SHALL write the text to the Token_File with owner-only permissions.
4. WHEN a registered invitation whose text is not kept is narrowed by id, THE Local_Backend SHALL require the text in the request.
5. IF the registry is unreadable or invalid, THEN THE Local_Backend SHALL return `registry_unreadable` and leave the file unchanged.

### Requirement 9: Connect to Kiro

**User Story:** As a developer, I want the exact MCP entry to paste, so that connecting Kiro takes one copy.

#### Acceptance Criteria

1. WHEN the connect view is requested, THE Local_Backend SHALL return the stdio entry (same shape as `init`) and the `serve --http` entry (`url` and `Authorization` header) with placeholder token text.
2. THE Console_UI SHALL give each entry a copy button and fill a just-created invitation into an entry only in browser memory.
3. THE Console SHALL NOT write under `.kiro/settings/`.

### Requirement 10: Audit history and live events

**User Story:** As a developer, I want to see what the gateway allowed and denied, so that I can trust it.

#### Acceptance Criteria

1. WHEN history is requested with optional kind, tool, and server filters, THE Local_Backend SHALL return matching audit-log events, newest first, reading at most the last 1 MiB and skipping invalid lines.
2. WHEN a live source URL is configured, THE Local_Backend SHALL validate it with Upstream_Policy, mint its own `uninvited__events` invitation on `/events/`, and read `GET /events`.
3. THE Local_Backend SHALL keep that invitation internal and never return it.
4. WHILE a live source is connected, THE Console_Server SHALL relay each event to browser streams as kind, timestamp, alias, tool, and reason only.
5. IF the source is refused or lost, THEN THE Local_Backend SHALL report `unauthorized` or `disconnected` and retry with bounded backoff.
6. THE Console_UI SHALL show history and live events as corkboard notes filterable by kind, tool, and server.

### Requirement 11: Usage

**User Story:** As a developer, I want to see how much of each budget is spent, so that I know when an invitation runs out.

#### Acceptance Criteria

1. WHEN usage is requested, THE Local_Backend SHALL return, for each registered budgeted block, the stored count and its `maxCalls`.
2. THE UsageStore SHALL provide a read-only `peek` that changes no count.
3. IF the usage store cannot be read, THEN THE Local_Backend SHALL return `usage_unreadable` for that invitation.

### Requirement 12: Packaging and accessibility

**User Story:** As a maintainer, I want the UI built and shipped with the gateway, so that `uninvited ui` works from an installed package.

#### Acceptance Criteria

1. THE Console_UI SHALL be a second Vite entry of `apps/dashboard` that reuses its theme tokens, styles, and diff table and builds into `packages/gateway/console-ui/`.
2. THE Console_Server SHALL find assets at `../console-ui/` relative to its compiled module, and the gateway `files` list SHALL include `console-ui`.
3. IF the asset directory is missing, THEN THE Console_Server SHALL still serve the API and a plain-text "UI not built" page.
4. THE built console HTML SHALL contain no inline script body and no `style` attribute.
5. THE Console_UI SHALL have zero axe violations at 375 px and 1280 px in every view and state.

### Requirement 13: No secret output

**User Story:** As a developer, I want no token, secret, or key to leak through the console, so that a screen share or pasted log is safe.

#### Acceptance Criteria

1. THE Console_Server SHALL include invitation text, the Console_Secret, a Console_Session, or a private key in no response except the Creation_Response and the session exchange.
2. THE Console_Server SHALL write no such value, header value, or tool argument to any log line.
3. WHEN the Console_Server writes an access log line, THE Console_Server SHALL record only method, route template, and status.
4. WHEN the creation dialog closes, THE Console_UI SHALL discard the invitation text from its state.

### Requirement 14: Documentation

**User Story:** As a user, I want the console documented, so that I can start it and know its limits.

#### Acceptance Criteria

1. THE README SHALL have a "Console" section with the command, URL flow, views, loopback limit, and the restart note from A2.
2. THE `tech.md` steering file SHALL list the new files, the `ui` command, and the `console-ui` build step.
3. THE `security-invariants.md` steering file SHALL gain rules for loopback-only binding, the secret and session, and no key export.
