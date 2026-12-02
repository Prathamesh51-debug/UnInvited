# Change-watch

Three ways to notice drift without opening the console.

### Webhooks

The console has a Webhooks tab (local and hosted). A webhook has a URL, a format (generic JSON, Slack, or Discord), and the event types it subscribes to.

- Each delivery is a POST with `X-UnInvited-Signature: v1=<lowercase hex>` (HMAC-SHA256 of the body, keyed with the webhook secret and bound to the timestamp) and `X-UnInvited-Timestamp` (seconds since the epoch). `X-UnInvited-Delivery` carries a delivery id. A receiver should recompute the signature, compare in constant time, and reject a timestamp outside its own replay window. `verifySignature` in `packages/gateway/src/webhooks/sign.ts` takes that window as an argument.
- The secret is shown once, when the webhook is created. List responses never include it. Hosted mode stores it sealed with AES-256-GCM.
- Payloads hold the event kind, time, server alias, tool name, and reason code. They never hold tokens, header values, or argument values.
- Delivery is bounded: a queue of 50 per webhook (the oldest pending item is dropped when it is full), 5 attempts with exponential backoff, a 5 s timeout per attempt, and a cap of 60 accepted deliveries per minute. A webhook whose deliveries exhaust all attempts 3 times is marked disabled.
- Hosted webhook URLs pass the same SSRF policy as hosted upstreams (security invariant 18): `https` only, no userinfo, port 443 or 8443, every resolved address checked, connection pinned to the checked address, no redirects. A rejected URL creates no webhook and no secret. Each workspace holds at most `WS_MAX_WEBHOOKS` webhooks (default 10).
- Local webhooks use the default upstream policy, which allows `http` on loopback hosts. Their state is in `.uninvited/webhooks.json` (owner-only), and a disabled webhook stays disabled across restarts.
- Slack and Discord payloads insert zero-width spaces to break links and mentions. How those clients render the escapes has not been verified.

### `uninvited diff --ci` and the action

`uninvited diff --ci --config <path>` checks every configured server against `uninvited.lock`, prints a markdown report on stdout, appends it to `$GITHUB_STEP_SUMMARY` when that variable is set, and exits 1 if any tool was added, removed, or changed, an identity is not approved, or a server is unreachable. It exits 0 only when everything matches. The composite action in [`action/`](../action/README.md) runs it in a workflow. CI must be able to reach or start the configured servers.

### Tracker page and feed

When the hosted server starts with `TRACKER_SERVERS` (a JSON array of `{alias, url}`, at most 20, each checked with the hosted URL policy), it polls those servers every `TRACKER_INTERVAL_MS` (default 1 hour, 1 minute to 24 hours) and records tool-definition changes. `/tracker` shows the history with field-level diffs, and `/tracker.rss` serves it as RSS. Both are unauthenticated.

- The list ships empty and only the operator can configure it. With it empty, both routes respond with an empty state, not an error.
- Whether a given public server answers `tools/list` without authentication is not verified. A server that does not answer is recorded as unreachable.
- History is capped at 200 rows per server. Unreachable polls never change the stored snapshot.
