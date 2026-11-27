# Requirements Document

## Introduction

Change-watch gives UnInvited three independent ways to notice drift without opening the console: outbound webhooks for gateway events (local and hosted, with generic, Slack, and Discord payload formats), a GitHub Action plus a CI-oriented `diff --ci` CLI mode that fails a pull request on tool drift, and a public, operator-configured tracker that fingerprints a fixed list of public MCP servers over time and publishes a page and an RSS feed of the changes it observes. Design: `design.md`.

Assumptions carried from the design:

- A1: Webhooks subscribe to the existing in-process `GatewayEvents` bus; no new transport-level event source is introduced.
- A2: A webhook delivery body is built only from `GatewayEvent` fields (`kind`, `ts`, `alias`, `tool`, `reason`) plus webhook/delivery identifiers; it never carries call arguments, header values, or token text.
- A3: No new `GatewayEventKind` is added for "approval pending" in this spec; the webhook event types offered are derived from existing event kinds and reason codes (`tool_quarantined`, `call_denied`, and an identity-changed classification derived from `reason: 'identity_mismatch'`).
- A4: Slack and Discord payload formats are additional serializations of the same minimal event; no argument values or secrets ever reach either format.
- A5: `diff --ci` reuses the same identity/tool evaluation and lockfile-reading functions the existing `diff` command uses, so CI and the local CLI agree on what counts as a change.
- A6: The tracker's server list is operator-configured only (never accepted from a visitor), defaults to empty, and ships with no claim that any listed server supports unauthenticated `tools/list`.
- A7: The tracker's connections reuse the existing hosted SSRF policy and pinned connector unchanged.
- A8: Tracker history rows are operator-level, not scoped to any workspace.

## Glossary

- **Webhook**: an operator- or workspace-owned outbound HTTP destination subscribed to one or more Webhook_Event_Types, with a per-webhook secret used to sign deliveries.
- **Webhook_Event_Type**: one of Tool_Changed, Tool_Quarantined, Call_Denied, Identity_Changed, each derived from an existing `GatewayEvent` kind and reason code.
- **Webhook_Dispatcher**: the component that enqueues a `GatewayEvent` for delivery to every subscribed Webhook and sends signed HTTP POST requests with bounded retries.
- **Webhook_Payload**: the JSON (or Slack/Discord-shaped) body of one delivery, built only from webhook/delivery identifiers and the `GatewayEvent` fields named in A2.
- **Delivery_Signature**: the HMAC-SHA256 signature of a delivery's timestamp and body under the webhook's secret, sent as a request header alongside the timestamp.
- **Replay_Window**: the maximum age, in both directions, a delivery's timestamp may have relative to the verifier's clock before verification rejects it.
- **Hosted_Upstream_Policy**, **Hosted_Connector**: the existing SSRF-safe URL policy and DNS-pinned connector used by hosted remote upstreams (`hosted/policy.ts`, `hosted/connector.ts`), reused unchanged for hosted webhooks and the tracker.
- **CI_Diff_Mode**: the `--ci` mode of the `diff` CLI command that iterates every configured server, compares live tool definitions and identity against `uninvited.lock`, renders a markdown summary, and sets its exit code from the comparison.
- **Change_Watch_Action**: the composite GitHub Action in `action/` that runs CI_Diff_Mode in a workflow.
- **Public_Tracker**: the hosted-mode component that periodically fingerprints a fixed, operator-configured list of public remote MCP servers and records a bounded history of fingerprint changes per server.
- **Tracker_History_Row**: one recorded observation for one tracked server: either a `change` row (added, removed, or changed tools, with field-level diffs) or an `unreachable` row.
- **Tracker_Snapshot**: the sorted list of (tool name, fingerprint) pairs observed for one tracked server at one poll.
- **GatewayEvent**, **ReasonCode**, **ToolDefinition**, **FieldChange**, **UpstreamPolicy**, **UpstreamConnector**: as defined in the existing gateway code and prior specs.

## Requirements

### Requirement 1: Webhook configuration and delivery

**User Story:** As an operator or workspace owner, I want to register a webhook URL that receives gateway events, so that I learn about a tool change, a denial, or an identity mismatch without opening the console.

#### Acceptance Criteria

1. WHEN a user creates a Webhook with a URL, a payload format, and a set of subscribed Webhook_Event_Types, THE Webhook_Dispatcher SHALL generate a per-webhook secret, return the secret exactly once in the creation response, and SHALL NOT return that secret in any later response.
2. WHEN a gateway event is classified into one or more subscribed Webhook_Event_Types for a Webhook, THE Webhook_Dispatcher SHALL enqueue one delivery per matched Webhook_Event_Type for that Webhook.
3. WHEN the Webhook_Dispatcher sends a delivery, THE Webhook_Dispatcher SHALL include a Delivery_Signature header computed over the delivery's timestamp and body with the webhook's secret, and SHALL include the timestamp as a separate header.
4. IF a delivery attempt times out or receives a non-2xx response, THEN THE Webhook_Dispatcher SHALL retry the delivery up to a bounded number of attempts with exponential backoff, and SHALL NOT retry indefinitely.
5. WHILE a Webhook's pending-delivery queue is at its bounded capacity, THE Webhook_Dispatcher SHALL discard the oldest pending delivery for that Webhook before enqueuing a new one, and SHALL NOT block the gateway event path.
6. THE Webhook_Dispatcher SHALL build every Webhook_Payload using only webhook/delivery identifiers and the `GatewayEvent` fields named in assumption A2, and SHALL NOT include a call argument value, a resolved header value, or token or invitation text in any Webhook_Payload.
7. WHERE a Webhook's format is Slack or Discord, THE Webhook_Dispatcher SHALL serialize the same Webhook_Payload fields into that format's expected body shape, and SHALL NOT include any field not permitted by Acceptance Criterion 1.6 in the serialized body.
8. WHEN a hosted workspace's Webhook is created, THE Hosted_Backend SHALL validate the Webhook's URL against the Hosted_Upstream_Policy and SHALL seal the generated secret before storing it.
9. IF a Webhook's URL is rejected by the applicable upstream policy (Hosted_Upstream_Policy for a hosted Webhook, the default upstream policy for a local Webhook), THEN THE Webhook_Dispatcher SHALL NOT create the Webhook, and SHALL NOT generate a secret for it.
10. WHEN a hosted Webhook's delivery is sent, THE Webhook_Dispatcher SHALL connect to the Webhook's URL only through the Hosted_Connector, so that a delivery never bypasses DNS pinning or reserved-address rejection.
11. WHILE a Webhook has exhausted its retry attempts repeatedly, THE Webhook_Dispatcher SHALL mark the Webhook disabled and SHALL make the disabled state visible to the console, rather than retrying it indefinitely.

### Requirement 2: CI drift detection

**User Story:** As a maintainer, I want a CI check that fails a pull request when a tool definition or server identity has drifted from the committed lockfile, so that an unreviewed tool change cannot merge silently.

#### Acceptance Criteria

1. WHEN CI_Diff_Mode runs, THE CI_Diff_Mode SHALL connect to every server configured in the gateway configuration and compare each server's live identity and tool definitions against `uninvited.lock` using the same evaluation functions the `diff` command uses.
2. IF any configured server has an added tool, a removed tool, a tool whose fingerprint differs from its pinned fingerprint, or an identity that is not approved, THEN THE CI_Diff_Mode SHALL exit with a non-zero exit code.
3. IF a configured server cannot be reached during CI_Diff_Mode, THEN THE CI_Diff_Mode SHALL treat that server as changed for the purposes of the exit code, and SHALL exit with a non-zero exit code.
4. WHEN every configured server's live identity and tool definitions match `uninvited.lock` exactly, THE CI_Diff_Mode SHALL exit with a zero exit code.
5. WHEN CI_Diff_Mode completes, THE CI_Diff_Mode SHALL print a markdown summary listing, per server, any added tools, any changed tools with their field-level differences, and any removed tools.
6. WHERE the `GITHUB_STEP_SUMMARY` environment variable is set to a non-empty value, THE CI_Diff_Mode SHALL append its markdown summary to the file named by that variable.
7. THE Change_Watch_Action SHALL invoke CI_Diff_Mode as its sole execution step, and SHALL NOT reference a GitHub Action dependency by a floating tag.

### Requirement 3: Public tracker of fixed public servers

**User Story:** As a visitor or operator, I want a public timeline of tool changes on a fixed set of public MCP servers, so that I can see drift on servers I don't control without UnInvited accepting an arbitrary URL from me.

#### Acceptance Criteria

1. THE Public_Tracker SHALL poll only the servers in its operator-configured list, and SHALL NOT accept a server URL submitted by a visitor.
2. WHERE the operator-configured server list is empty, THE Public_Tracker SHALL remain disabled, and the tracker page and feed SHALL state that the list ships empty.
3. WHEN a poll of a tracked server produces a Tracker_Snapshot that differs from the snapshot most recently stored for that server, THE Public_Tracker SHALL append a `change` Tracker_History_Row recording the added, removed, and changed tools since that last stored snapshot.
4. IF a poll of a tracked server produces a Tracker_Snapshot identical to the snapshot most recently stored for that server, THEN THE Public_Tracker SHALL NOT append a Tracker_History_Row for that poll.
5. IF a tracked server cannot be reached during a poll, THEN THE Public_Tracker SHALL append an `unreachable` Tracker_History_Row, and SHALL NOT treat that poll's outcome as the new most-recently-stored snapshot.
6. WHILE a tracked server's stored history is at its configured row cap, THE Public_Tracker SHALL remove its oldest row before appending a new one, so that the stored row count for that server never exceeds the configured cap.
7. WHEN a tracked server's connection is attempted, THE Public_Tracker SHALL connect only through the Hosted_Connector and SHALL check the server's URL against the Hosted_Upstream_Policy at configuration load time.
8. THE Public_Tracker SHALL serve a public, unauthenticated `/tracker` page showing each tracked server's history in reverse-chronological order with field-level differences for changed tools.
9. THE Public_Tracker SHALL serve a public, unauthenticated `/tracker.rss` feed containing one entry per Tracker_History_Row across all tracked servers, newest first.
10. THE Public_Tracker documentation and UI SHALL state that whether a given tracked server permits unauthenticated `tools/list` is not verified by the tracker itself.
