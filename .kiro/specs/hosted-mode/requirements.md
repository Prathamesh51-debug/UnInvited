# Requirements Document

## Introduction

Hosted mode lets a visitor use UnInvited from the live site without a terminal or local install. A visitor gets an isolated workspace with no sign-up, adds a remote MCP server by HTTPS URL or uses the built-in demo server, approves tool identities and fingerprints, maps resources, creates and narrows invitations, revokes them, watches live calls, and copies a personal gateway URL and the Kiro `mcp.json` entry. The existing scripted scenarios remain available as a separate Watch page. Design: `design.md`.

Assumptions carried from the design:

- A1: `node:sqlite` runs on Node 24.11.1 with no flags; it is the hosted store, with an in-memory store for tests.
- A2: Hosted mode is enabled by `HOSTED_MODE=1`; without it the server behaves as today.
- A3: The operator declares persistence with `DATA_PERSISTENT=1`; the default is ephemeral, and the UI states this plainly.
- A4: One server process; no multi-instance coordination.
- A5: Hosted upstream URLs use ports 443 or 8443 only.
- A6: Upstream header values are literals sealed at rest; `env:NAME` references are not used in hosted mode.
- A7: The server never keeps invitation token text; narrowing requires the parent token to be supplied again.
- A8: The Kiro `mcp.json` entry shows the literal placeholder `<invitation>` for the token.

## Glossary

- **Hosted_Backend**: the `ConsoleBackend` implementation (`createHostedBackend`) serving one authenticated workspace over the `WorkspaceStore`.
- **Workspace**: an isolated unit of state (config, lockfile, invitation registry, usage, revocations, audit) identified by a public id and protected by a workspace key.
- **Workspace_Key**: a high-entropy bearer secret shown once at creation or rotation; the server stores only its keyed hash.
- **Workspace_Store**: the durable or in-memory store of all workspace data, implemented over `node:sqlite` or an in-memory map.
- **Master_Key**: the server operator's `UNINVITED_MASTER_KEY`, used to derive encryption and hashing subkeys.
- **Hosted_Gateway**: the per-workspace `Gateway` served at `POST /mcp/:id`, built from that workspace's config, lock, authority, usage, and revocation data.
- **Hosted_Upstream_Policy**: the stricter `UpstreamPolicy` and DNS-vetting connector used only for hosted remote servers.
- **Demo_Upstream**: the in-process, no-socket MCP server (crypt-files based) available to every workspace, with a changeling toggle.
- **Ephemeral_Data**: workspace data stored without a persistent disk; lost on process restart or redeploy.
- **Console_API**: the existing `ConsoleBackend` route table, mounted under `/api/ws/*` for hosted mode.
- **Gateway_Event**, **Invitation**, **Revocation_Id**, **Upstream_Policy**, **Usage_Store**, **Revocation_Store**: as defined in `product.md` and existing specs.

## Requirements

### Requirement 1: Create and enter a workspace without sign-up

**User Story:** As a visitor, I want to get a working UnInvited workspace without creating an account, so that I can try the product immediately from the live site.

#### Acceptance Criteria

1. WHEN a visitor requests a new workspace, THE Hosted_Backend SHALL create a Workspace with a unique public id and return a Workspace_Key exactly once in that response.
2. WHEN the global workspace cap configured by `MAX_WORKSPACES` is already reached, THE Hosted_Backend SHALL refuse workspace creation with a capacity response and SHALL NOT create a partial Workspace.
3. WHEN a visitor supplies a previously issued Workspace_Key for a known workspace id, THE Hosted_Backend SHALL authenticate the request as that Workspace.
4. IF a request supplies a Workspace_Key that does not match the stored hash for its claimed workspace id, THEN THE Hosted_Backend SHALL deny the request with an unauthorized response.
5. WHEN a visitor requests key rotation for their Workspace, THE Hosted_Backend SHALL generate a new Workspace_Key, store only its hash, return the new key exactly once, and SHALL deny all subsequent requests using the previous key.
6. THE Hosted_Backend SHALL NOT use cookies to authenticate any Console_API, Hosted_Gateway, or live-event request.

### Requirement 2: Workspace isolation

**User Story:** As a visitor, I want my workspace's servers, approvals, and invitations kept separate from every other visitor's, so that no one else can read or change my data.

#### Acceptance Criteria

1. WHEN a request is authenticated as Workspace A, THE Hosted_Backend SHALL read and modify only data scoped to Workspace A.
2. IF a request authenticated as Workspace A names a resource belonging to Workspace B, THEN THE Hosted_Backend SHALL respond as if that resource does not exist for Workspace A.
3. THE Hosted_Backend SHALL store only a keyed hash of each Workspace_Key, never the key itself.
4. WHEN the Workspace_Store is queried for any table that holds workspace data, THE Workspace_Store SHALL filter every query by the requesting workspace's id.
5. WHEN a workspace is deleted or expires, THE Workspace_Store SHALL remove all data scoped to that workspace.
6. FOR ALL pairs of distinct workspaces and all sequences of Console_API calls, data written under one workspace's key SHALL remain unreadable and unmodifiable through the other workspace's key.

### Requirement 3: SSRF protection for hosted remote servers

**User Story:** As the operator, I want the hosted gateway to refuse connections to internal and reserved network addresses, so that a malicious upstream URL cannot reach infrastructure behind the gateway.

#### Acceptance Criteria

1. WHEN a hosted upstream URL is checked, THE Hosted_Upstream_Policy SHALL require the `https` scheme, no userinfo, and a port of 443 or 8443.
2. WHEN a hosted upstream hostname resolves to one or more IP addresses, THE Hosted_Upstream_Policy SHALL reject the connection if any resolved address falls in a loopback, link-local, private, carrier-grade NAT, multicast, reserved, documentation, or cloud-metadata range, for both IPv4 and IPv6 including IPv4-mapped, 6to4, and NAT64 well-known-prefix encodings.
3. WHEN a hosted upstream connection is permitted, THE Hosted_Backend SHALL resolve the hostname exactly once per connection attempt and connect only to the vetted address, without a second resolution of the same hostname for that attempt.
4. WHEN a hosted upstream connection is established, THE Hosted_Backend SHALL send the original hostname as the TLS server name and the `Host` header, while connecting the socket to the vetted IP address.
5. IF a hosted upstream response is a redirect, THEN THE Hosted_Backend SHALL NOT follow it.
6. THE Hosted_Backend SHALL NOT spawn a child process for any hosted upstream connection.
7. WHEN a visitor submits a stdio server definition in hosted mode, THE Hosted_Backend SHALL reject it.

### Requirement 4: Key management and encryption at rest

**User Story:** As the operator, I want workspace root keys and upstream credentials encrypted at rest under a server-held master key, so that reading the data store alone does not expose secrets.

#### Acceptance Criteria

1. WHEN the server starts with `HOSTED_MODE` enabled, THE Hosted_Backend SHALL require `UNINVITED_MASTER_KEY` to decode as exactly 32 bytes of base64, and SHALL exit without binding a port if it does not.
2. WHEN a workspace's Biscuit root private key or an upstream header value is stored, THE Hosted_Backend SHALL encrypt it with AES-256-GCM under a subkey derived from the Master_Key.
3. IF a sealed value is read back with a different workspace id, a different purpose, or any altered ciphertext byte, THEN THE Hosted_Backend SHALL fail to open it and SHALL NOT return partial plaintext.
4. THE Hosted_Backend SHALL NOT return a workspace's root private key or the Master_Key in any API response, log line, or audit row.
5. THE Hosted_Backend SHALL load the Biscuit module only through the existing authority package loader.

### Requirement 5: Add and manage upstream servers

**User Story:** As a visitor, I want to add a remote MCP server by URL or use the built-in demo server, so that I can see tool pinning and invitations work against something real.

#### Acceptance Criteria

1. WHEN a visitor adds an HTTPS upstream server URL, THE Hosted_Backend SHALL validate it against the Hosted_Upstream_Policy before storing it.
2. IF an upstream URL fails the Hosted_Upstream_Policy, THEN THE Hosted_Backend SHALL reject the addition without storing it and SHALL NOT disclose the resolved IP address in the response.
3. WHEN a visitor requests the Demo_Upstream, THE Hosted_Backend SHALL make it available without opening a network socket.
4. WHEN a visitor toggles the Demo_Upstream's changeling flag, THE Demo_Upstream SHALL change its tool description so that the next identity or tool check reports a mismatch.
5. WHILE a workspace has reached its configured server, tool, or invitation count limit, THE Hosted_Backend SHALL reject further additions of that kind with a quota response.

### Requirement 6: Invitations equal local behavior and only narrow

**User Story:** As a visitor, I want hosted invitations to behave exactly like the CLI and local console invitations, so that the product I am trying matches the one documented for local use.

#### Acceptance Criteria

1. WHEN a visitor creates an invitation through the Hosted_Backend, THE Hosted_Backend SHALL build it with the same tools, resource prefixes, rules, and fingerprint bindings as the equivalent local invitation created from the same inputs.
2. WHEN a visitor narrows an existing invitation, THE Hosted_Backend SHALL produce a token whose authority is a subset of its parent's authority.
3. THE Hosted_Backend SHALL return invitation token text only in the response that creates or narrows that specific invitation.
4. WHEN a visitor revokes an invitation, THE Hosted_Backend SHALL deny that invitation and every invitation narrowed from it on every subsequent call.
5. THE Hosted_Backend SHALL NOT retain invitation token text after returning it, requiring the parent token to be supplied again for narrowing.

### Requirement 7: Hosted gateway enforcement

**User Story:** As a visitor, I want every tool call made through my gateway URL to pass both the tool-identity check and the authority check, so that the hosted gateway behaves like the local one.

#### Acceptance Criteria

1. WHEN a tool call is received at the Hosted_Gateway, THE Hosted_Gateway SHALL deny it unless both the tool-identity check and the authority check allow it.
2. IF the authority check denies a call for any reason, including an unmapped tool, a missing or invalid token, a revoked block, or an exhausted budget, THEN THE Hosted_Gateway SHALL deny the call.
3. IF the Usage_Store or Revocation_Store returns an error while evaluating a call, THEN THE Hosted_Gateway SHALL deny the call.
4. WHEN a call is allowed, THE Hosted_Gateway SHALL charge its declared budgets to every block of the token chain that declares one.
5. WHEN an unknown workspace id is requested at the Hosted_Gateway, THE Hosted_Gateway SHALL respond as not found.
6. THE Hosted_Gateway SHALL accept only `tools/list`, `tools/call`, required MCP lifecycle methods, and `notifications/tools/list_changed`, denying every other method.

### Requirement 8: Live events and audit per workspace

**User Story:** As a visitor, I want to watch my own calls live and review their history, so that I can see UnInvited enforcing the two checks in real time.

#### Acceptance Criteria

1. WHEN a visitor's Workspace_Key authenticates a request to that workspace's live-event stream, THE Hosted_Backend SHALL stream only Gateway_Events belonging to that workspace.
2. IF a live-event stream request is not authenticated with the correct Workspace_Key for the requested workspace id, THEN THE Hosted_Backend SHALL deny the stream.
3. THE Hosted_Backend SHALL retain only the newest configured number of audit rows per workspace, discarding older rows first.
4. THE Hosted_Backend SHALL NOT include argument values, token text, or header values in any Gateway_Event or audit row.

### Requirement 9: Honest display of hosted limits

**User Story:** As a visitor, I want to know when my data is not durable and when something I asked for is not available in hosted mode, so that I am not surprised later.

#### Acceptance Criteria

1. WHILE `DATA_PERSISTENT` is not set, THE Hosted_Backend SHALL report the workspace as ephemeral in its workspace information response.
2. WHEN the hosted UI displays workspace information and the workspace is ephemeral, THE Hosted_Backend's client SHALL display a banner stating that data is lost on restart or redeploy.
3. WHEN a visitor requests a stdio upstream or any capability not available in hosted mode, THE Hosted_Backend SHALL respond with a policy-denied result rather than silently ignoring the request.

### Requirement 10: One server, both experiences

**User Story:** As a visitor, I want to land on a working page whether I want to try hosted mode or watch the existing scripted demo, so that both experiences are reachable from one deployed site.

#### Acceptance Criteria

1. WHEN `HOSTED_MODE` is enabled and a visitor requests the root path, THE server SHALL serve the hosted landing experience offering workspace creation, entering an existing key, and watching the scripted demo.
2. WHEN a visitor requests the scripted-demo path, THE server SHALL serve the existing scenario dashboard unchanged in behavior.
3. WHEN `HOSTED_MODE` is not enabled, THE server SHALL serve the scenario dashboard at the root path as it does today.
4. THE server SHALL continue to answer `/healthz` with its existing health-check behavior regardless of `HOSTED_MODE`.

### Requirement 11: Copy a working Kiro entry

**User Story:** As a visitor, I want to copy my personal gateway URL and a ready-made Kiro `mcp.json` entry, so that I can connect Kiro to my hosted workspace.

#### Acceptance Criteria

1. WHEN a visitor requests their connect entry, THE Hosted_Backend SHALL return an HTTP MCP entry containing the workspace's gateway URL and an `Authorization` header template.
2. THE Hosted_Backend SHALL represent the invitation token in the connect entry as a placeholder, never as real token text.
3. THE Hosted_Backend SHALL NOT include a stdio connect entry for a hosted workspace.
