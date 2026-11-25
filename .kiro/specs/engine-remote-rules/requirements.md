# Requirements Document

## Introduction

This spec adds the shared engine pieces that later UnInvited steps (a local console UI, npm
packages, a hosted multi-workspace console, human approval of risky calls, change-watch webhooks,
and per-task invitations in Kiro) will build on: a remote (`http`) upstream kind, an HTTP front end
for the gateway itself, a typed event stream, richer invitation rules (argument constraints, a
time-of-day window, one-time use and call budgets), and revocation. Every new rule stays inside the
existing two-check model (identity pinning, then Biscuit authority) and the existing
narrowing-only contract. The design is in `design.md`.

## Glossary

- **Gateway**: `@uninvited/gateway`, the process that proxies tool traffic between an agent and
  upstream MCP servers.
- **Authority_Package**: `@uninvited/authority`, the package holding Biscuit code.
- **Invitation**: a serialized Biscuit capability token.
- **Revocation_Id**: the hexadecimal identifier returned by a token's `getRevocationIdentifiers()`
  for its last block, naming the specific invitation presented (not its root).
- **Upstream**: an MCP server the Gateway connects to on an agent's behalf, configured as `stdio`
  or `http`.
- **Upstream_Policy**: the interface that decides whether a Gateway may connect to an `http`
  Upstream URL and bounds its connection and response.
- **HTTP_Endpoint**: the Gateway's own HTTP front end (`serve --http`), exposing `/mcp` and
  `/events`.
- **Gateway_Event**: a typed record emitted for an allowed call, a denied call, a quarantined
  tool, a tool-list change, an upstream connection outcome, or an invitation use.
- **Usage_Store**: the interface that durably counts calls made under a given Revocation_Id.
- **Revocation_Store**: the interface that durably records which Revocation_Ids are revoked.
- **Argument_Constraint**: a narrowing rule limiting a declared tool argument to an exact value
  set or a suffix match.
- **Window**: a narrowing rule limiting authorization to a UTC time-of-day range.
- **CLI**: the `uninvited` command (`runCli`).
- **Verdict**: `ALLOW` or `DENY`.
- **Session**: the identifier the Gateway process binds an Invitation to, independent of transport.

## Requirements

### Requirement 1: Remote upstream configuration

**User Story:** As a gateway operator, I want to configure a remote MCP server as an upstream, so
that the Gateway can proxy tool calls to a server that is not a local child process.

#### Acceptance Criteria

1. WHERE a server entry in the Gateway config has `transport: "http"`, THE Gateway SHALL accept an
   optional `headers` map of string values for that entry.
2. WHEN a configured header value matches the pattern `env:NAME`, THE Gateway SHALL resolve it from
   the named environment variable at connection time.
3. IF a configured `headers` value matching `env:NAME` has no corresponding environment variable
   set, THEN THE Gateway SHALL fail to connect that Upstream and report `identity_error` or
   `upstream_unavailable` without the header name's resolved value.
4. THE Gateway SHALL NOT include any resolved header value in a log line, an audit event, or a
   Gateway_Event.

### Requirement 2: Connecting to a remote upstream

**User Story:** As a gateway operator, I want the Gateway to connect to a remote upstream the same
way it connects to a local one, so that identity pinning and tool-call proxying work unchanged.

#### Acceptance Criteria

1. WHEN the Gateway starts an Upstream with `transport: "http"`, THE Gateway SHALL connect using a
   Streamable HTTP client transport.
2. WHEN a remote Upstream connects successfully, THE Gateway SHALL compute its identity the same
   way an already-approved remote identity kind is computed, from the URL and the upstream's tool
   fingerprints.
3. IF a remote Upstream's URL is rejected by the configured Upstream_Policy, THEN THE Gateway SHALL
   deny that Upstream's connection and SHALL NOT attempt to connect.
4. IF a remote Upstream does not respond within the Upstream_Policy's connect timeout, THEN THE
   Gateway SHALL treat the Upstream as unavailable.
5. IF a remote Upstream's response exceeds the Upstream_Policy's maximum response size, THEN THE
   Gateway SHALL discard the response and treat the call as failed.
6. WHILE a remote Upstream is connected, THE Gateway SHALL apply the same identity and authority
   checks to its tool calls as it applies to a stdio Upstream's tool calls.

### Requirement 3: Default upstream URL policy

**User Story:** As a gateway operator, I want a default policy that rejects obviously unsafe remote
upstream URLs, so that a misconfigured or malicious config entry cannot make the Gateway connect
somewhere unintended.

#### Acceptance Criteria

1. IF a remote Upstream URL's scheme is neither `https` nor `http`, THEN THE Upstream_Policy SHALL
   reject the URL.
2. IF a remote Upstream URL has scheme `http` and its host is not a loopback host, THEN THE
   Upstream_Policy SHALL reject the URL.
3. IF a remote Upstream URL contains userinfo, THEN THE Upstream_Policy SHALL reject the URL.
4. THE Upstream_Policy SHALL be replaceable by the Gateway's caller with an alternative
   implementation of the same interface.

### Requirement 4: HTTP gateway endpoint

**User Story:** As an agent operator, I want to reach the Gateway over HTTP instead of only stdio,
so that a remote agent or a future console can use the same Gateway process.

#### Acceptance Criteria

1. WHEN the Gateway is started with `serve --http`, THE Gateway SHALL expose its proxy over a
   Streamable HTTP transport at the path `/mcp`.
2. THE HTTP_Endpoint SHALL bind to `127.0.0.1` when no host is specified.
3. IF the HTTP_Endpoint is configured to bind to a non-loopback host without `ALLOWED_HOSTS` set,
   THEN THE Gateway SHALL refuse to start the HTTP_Endpoint.
4. WHEN the HTTP_Endpoint receives a request, THE HTTP_Endpoint SHALL validate its `Host` header
   and its `Origin` header before processing the request further.
5. WHEN the HTTP_Endpoint receives a request whose `Host` or `Origin` header is not allowed, THE
   HTTP_Endpoint SHALL reject the request without forwarding it to the proxy.
6. WHEN the HTTP_Endpoint receives a `tools/call` or `tools/list` request, THE HTTP_Endpoint SHALL
   read the Invitation from the request's `Authorization: Bearer` header.
7. THE HTTP_Endpoint SHALL enforce a maximum request body size.
8. THE HTTP_Endpoint SHALL enforce a per-client-address rate limit.
9. THE HTTP_Endpoint SHALL NOT write an Invitation's token text to a log line.
10. WHEN the HTTP_Endpoint processes a `tools/call` request, THE HTTP_Endpoint SHALL bind the
    Invitation's Session to the same per-process Session value the Gateway uses for its stdio
    transport, independent of the request's transport-level connection identifier.

### Requirement 5: Gateway event stream

**User Story:** As a developer of a future console or webhook, I want a typed stream of Gateway
events, so that I can build a UI or notification system without re-deriving the audit log's
redaction rules.

#### Acceptance Criteria

1. WHEN the Gateway allows or denies a tool call, THE Gateway SHALL emit a Gateway_Event of kind
   `call_allowed` or `call_denied`.
2. WHEN the Gateway quarantines a tool, changes its view of an upstream's tool list, connects to an
   upstream, fails to connect to an upstream, or uses an Invitation to authorize a call, THE
   Gateway SHALL emit a Gateway_Event of the matching kind.
3. THE Gateway SHALL make emitted Gateway_Events available to any subscriber registered before the
   event is emitted.
4. THE Gateway SHALL NOT include an Invitation's token text in any field of a Gateway_Event.
5. THE Gateway SHALL NOT include a tool call's argument values in any field of a Gateway_Event.
6. WHERE the Gateway is started with `serve --http`, THE HTTP_Endpoint SHALL expose Gateway_Events
   as a server-sent-event stream at `/events`, subject to the same `Host` and `Origin` validation
   as `/mcp`.
7. THE HTTP_Endpoint SHALL bound the number of past Gateway_Events it retains for replay to a late
   `/events` subscriber.

### Requirement 6: Argument constraints on an invitation

**User Story:** As an invitation holder, I want to narrow an invitation so it only covers calls
with specific argument values, so that I can delegate a more specific capability than a resource
prefix alone expresses.

#### Acceptance Criteria

1. WHEN an Invitation is narrowed with an exact-value Argument_Constraint for a named argument,
   THE Authority_Package SHALL deny any later authorization request whose value for that argument
   is not in the declared set.
2. WHEN an Invitation is narrowed with a suffix Argument_Constraint for a named argument, THE
   Authority_Package SHALL deny any later authorization request whose value for that argument does
   not end with the declared suffix after normalization.
3. THE Authority_Package SHALL normalize an argument value used in a suffix comparison by
   lowercasing it before comparison.
4. IF an argument value supplied to an authorization request contains a NUL character or a C0 or
   C1 control character, THEN THE Authority_Package SHALL deny the request.
5. THE Authority_Package SHALL pass every argument value to its Datalog evaluation only as a bound
   parameter of a fixed code template, never by constructing Datalog source text from the value.

### Requirement 7: Time-of-day window on an invitation

**User Story:** As an invitation holder, I want to narrow an invitation so it is only usable during
a specific time-of-day range, so that I can delegate authority that expires outside expected
working hours.

#### Acceptance Criteria

1. WHEN an Invitation is narrowed with a Window, THE Authority_Package SHALL deny any later
   authorization request whose request time, expressed as UTC minutes since midnight, falls
   outside the declared range.
2. WHERE a declared Window's end is earlier than its start, THE Authority_Package SHALL treat the
   Window as spanning midnight.

### Requirement 8: One-time use and call budgets on an invitation

**User Story:** As an invitation holder, I want to narrow an invitation so it can be used only a
limited number of times, so that a leaked or over-shared invitation has bounded effect.

#### Acceptance Criteria

1. WHEN an Invitation is narrowed with a call budget of N, THE Gateway SHALL allow at most N
   authorized calls under that Invitation's Revocation_Id.
2. WHEN an Invitation is narrowed as one-time use, THE Gateway SHALL allow at most one authorized
   call under that Invitation's Revocation_Id.
3. IF a call under a budgeted Invitation's Revocation_Id would exceed its declared budget, THEN THE
   Gateway SHALL deny the call even when the Invitation's Biscuit authorization alone would allow
   it.
4. IF the Gateway cannot durably record a call against a budgeted Invitation's Revocation_Id, THEN
   THE Gateway SHALL deny the call.
5. THE Gateway SHALL provide a call-budget tracking implementation backed by memory and an
   alternative implementation backed by a file under the Gateway's state directory.

### Requirement 9: Revocation

**User Story:** As a gateway operator, I want to revoke a specific invitation, so that a leaked or
no-longer-needed invitation stops working immediately without waiting for its expiry.

#### Acceptance Criteria

1. WHEN the CLI's `revoke` command is given a token, THE CLI SHALL record that token's
   Revocation_Id as revoked.
2. WHEN the CLI's `revoke` command is given a value matching the Revocation_Id format, THE CLI
   SHALL record that value as revoked without requiring the full token text.
3. WHEN the Gateway evaluates an authorization request for an Invitation whose Revocation_Id is
   recorded as revoked, THE Gateway SHALL deny the request regardless of what its Biscuit
   authorization alone would allow.
4. THE Gateway SHALL apply a revocation to a request received over the HTTP_Endpoint the same way
   it applies the revocation to a request received over stdio.
5. THE Gateway SHALL provide a revocation tracking implementation backed by memory and an
   alternative implementation backed by a file under the Gateway's state directory.
6. IF the Gateway cannot determine whether an Invitation's Revocation_Id is revoked, THEN THE
   Gateway SHALL deny the request.

### Requirement 10: CLI support for the new rules

**User Story:** As an operator minting or testing invitations, I want command-line flags for the
new narrowing rules and for revocation, so that I do not need to write Datalog by hand.

#### Acceptance Criteria

1. WHERE the `invite` or `narrow` command is given one or more `--arg name=value` options, THE CLI
   SHALL add an exact-value Argument_Constraint for each named argument.
2. WHERE the `invite` or `narrow` command is given one or more `--arg-suffix name=suffix` options,
   THE CLI SHALL add a suffix Argument_Constraint for each named argument.
3. WHERE the `invite` or `narrow` command is given a `--window HH:MM-HH:MM` option, THE CLI SHALL
   add the corresponding Window to the Invitation.
4. WHERE the `invite` or `narrow` command is given a `--max-calls N` option, THE CLI SHALL add a
   call budget of N to the Invitation.
5. WHERE the `invite` or `narrow` command is given a `--once` option, THE CLI SHALL add a call
   budget of one to the Invitation.
6. IF the `invite` or `narrow` command is given both `--max-calls` and `--once`, THEN THE CLI SHALL
   reject the command with a usage error.
7. WHERE the `check` command is given one or more `--arg name=value` options, THE CLI SHALL include
   those argument values in the authorization request it builds.
8. IF a `--window` value does not match the `HH:MM-HH:MM` format, THEN THE CLI SHALL reject the
   command with a usage error without contacting the key store.

## Non-Functional Notes

These notes record scope boundaries from the design that are not independently testable
acceptance criteria: the Upstream_Policy's default rejects only scheme, userinfo, and
non-loopback-`http`, deferring a general private-address blocklist to a later hosted-console step;
`check` does not consult a Usage_Store and cannot predict a budget's remaining count; argument
normalization covers ASCII case and control-character stripping only, not Unicode confusable
characters.
