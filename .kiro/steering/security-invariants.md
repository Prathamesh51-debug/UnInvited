---
inclusion: always
---
# UnInvited: security invariants

Each rule has a one-line reason. Rules marked (Day 1) are enforced from the first commit; the others
apply as soon as the code they cover exists.

1. Default deny: unmapped tools, unapproved tools, and unknown MCP methods are denied.
   - Why: stops fail-open bypass, where a tool that a server adds after approval runs without either check.
2. Normalize resource paths before any policy check. Reject `..`, encoded separators (`%2F`, `%5C`, and
   their double-encoded forms), and paths that are not absolute.
   - Why: stops path traversal: `/case/42/../../hr/x` passes a plain `starts_with` check but resolves to `/hr/x`.
3. Invitations (tokens) are bound to a session; a token from another session is denied.
   - Why: stops reuse of stolen bearer tokens; without binding, whoever copies an invitation can use it.
4. Proxy only tool traffic (`tools/list`, `tools/call`) and `notifications/tools/list_changed`. MCP lifecycle
   messages (`initialize`, `ping`) are answered as the protocol requires; every other method is denied.
   - Why: other methods, such as `resources/read` or `sampling/createMessage`, would bypass both checks.
5. No secrets in code or logs (Day 1): `.env*`, `*.key`, and `*.pem` are ignored by git; spikes never print
   private keys or tokens.
   - Why: the repo and CI logs are public; a leaked private key or token lets anyone mint or reuse invitations.
6. Root keys live in `~/.uninvited/` with owner-only permissions (`0700` directory and `0600` files on POSIX;
   an ACL limited to the current user on Windows).
   - Why: stops forgery: another local user who reads the root private key can mint any invitation.
7. Never log the user's LLM API key and never send it to any server.
   - Why: stops key theft: a key in a log or on a server can be stolen there and used on the user's account.
8. HTTP binds to `127.0.0.1` by default; `HOST=0.0.0.0` is allowed only in the container, where `ALLOWED_HOSTS` is mandatory, and the `Host` and `Origin` headers are always validated.
   - Why: stops DNS rebinding, where a web page re-points its domain to `127.0.0.1` to call the local API.
9. The `PreToolUse` hook guards `write` only. Nothing in the project claims to protect `shell`.
   - Why: avoids false assurance: `shell` can make any write the hook would block (`echo x > file`).
10. Request data goes into Biscuit Datalog only as template parameters, never by string concatenation.
    - Why: stops Datalog injection: a spliced value containing `"`, `)`, or `;` can add its own facts or policies.
11. Remote upstream URLs pass an `UpstreamPolicy` before any connection: `https`, or `http` only for loopback hosts, and no userinfo. Timeouts and a response size cap apply.
    - Why: stops a config entry from sending the gateway to a plaintext or credentialed URL. It is not a private-address blocklist, so internal `https` hosts are still reachable; do not claim SSRF protection.
12. Header values from `env:NAME` are resolved at connect time and never reach a log line, audit event, or gateway event.
    - Why: these are usually upstream credentials; the repo and CI logs are public.
13. Gateway events carry only kind, time, server alias, tool name, and a reason code: never token text, argument values, or header values. `/events` needs an invitation for the reserved tool `uninvited__events` on `/events/`.
    - Why: the stream can be shown to a console; the arguments and tokens it would leak are the secrets this project protects.
14. Budgets are charged to every block of the token chain that declares one, and revoking any block id denies the token and its descendants. A usage or revocation store error denies the call.
    - Why: stops a narrowed child from outspending its parent and stops an unreadable store from becoming allow-by-default.
15. `uninvited ui` binds `127.0.0.1` only and has no host option; it reads neither `HOST` nor `ALLOWED_HOSTS`. `Host` (with the bound port) and `Origin` are checked before the body, authentication, or static files.
    - Why: stops DNS rebinding and cross-site calls from a web page to the console.
16. Every console route except `POST /api/session` needs a session bearer. The console secret is random, printed once in a URL fragment, single use, and locked out after 10 failed exchanges; sessions are in memory, capped, and expire. No cookies.
    - Why: stops other local processes and web pages from driving the console; a fragment never reaches a log or Referer header.
17. The console never returns, logs, or writes the root private key outside the key directory, and invitation text appears only in the creation response. The console secret, sessions, tokens, header values, and arguments never reach a log line; the access log holds method, route template, and status only. The registry holds no token text.
    - Why: stops key theft and token leaks through a screen share, pasted log, or saved file.
18. Hosted upstreams pass a stricter policy: `https` only, no userinfo, port 443 or 8443, no stdio. The connector resolves the hostname once, checks every answer against the reserved ranges (loopback, private, link-local, carrier-grade NAT, multicast, reserved, documentation, metadata; IPv4, IPv6, IPv4-mapped, 6to4, NAT64), connects only to the checked address with the original name as TLS server name, and never follows redirects. Unparseable addresses are denied.
    - Why: stops SSRF through a hostile URL, DNS rebinding between check and connect, and redirects to internal hosts.
19. Hosted workspace data is isolated. Every store query filters by workspace id, a request authenticated as one workspace sees another's resources as nonexistent, and expiry removes all of a workspace's rows. No cookies authenticate any hosted route.
    - Why: stops one visitor from reading or changing another's servers, approvals, or invitations.
20. Workspace keys are stored only as HMAC-SHA256 hashes under a subkey of `UNINVITED_MASTER_KEY`, compared in constant time, and shown once. Root private keys and header values are sealed with AES-256-GCM under an HKDF subkey, with workspace id and purpose as authenticated data. A wrong id, wrong purpose, or altered byte fails to open. The master key must decode to exactly 32 bytes or the server does not bind a port. Neither the master key, the workspace key, nor a root private key appears in a response, log, or audit row.
    - Why: stops a copied database from yielding keys or credentials, and stops a sealed value from being moved to another workspace.
21. Hosted mode spawns no process and keeps no invitation token text. Stdio server definitions are rejected with a policy-denied result, and the connect entry holds the placeholder `<invitation>`. The stores reject NUL characters.
    - Why: stops a visitor from running code on the host, and keeps a database leak from exposing live tokens.
22. Human approval is default deny and single use. A call matching an approval rule is forwarded only after an Allow for its own request id. Deny, the hold limit, a full queue, a closed gateway, a dropped connection, and an unreadable store or rules source each deny with their own `approval_*` reason. One decision file per id is written with `wx`, and one compare-and-set consumes a grant, so a request releases at most one call, and only a call with the same alias, tool, fingerprint, resource, and arguments digest.
    - Why: stops a replayed or shared Allow from releasing a second call or a different one.
23. Approval never widens authority. The gate runs only after the identity and authority checks both allow, a released call runs both checks again with a fresh tool list and lock, and a fingerprint that differs from the held one is denied with `approval_stale`. Budgets are charged only on that second pass. Hosted approval requests are kept per workspace in memory, so another workspace's id is `not_found`, and a restart or rebuild denies every hold.
    - Why: stops an old yes from covering a changed tool, a revoked or expired invitation, or another workspace.
24. Approval output is private. Events, audit lines, and MCP deny text carry names, ids, and reason codes only, never argument values or tokens. Argument values appear only in the opt-in preview, as at most a 4-character prefix and the length (length only for secret-looking values), and in the resource field, both returned only by the authenticated approvals list. The digest key is random per gate and never stored.
    - Why: stops the approver's queue and the logs from leaking the arguments and tokens this project protects.
25. Webhook deliveries are signed, private, and policed. Each POST carries `X-UnInvited-Signature: v1=<lowercase hex>` (HMAC-SHA256 over the body and `X-UnInvited-Timestamp`), and verification rejects any other form, a body, timestamp, or secret that differs, and a timestamp outside the receiver's window. The secret is shown once and never listed; hosted mode seals it with AES-256-GCM (purpose `webhook`). Payloads carry kind, time, alias, tool name, and reason code only, never tokens, header values, or argument values. Hosted webhook URLs pass the invariant 18 policy and connector, and a rejected URL creates no webhook and no secret. Local webhooks use the default upstream policy (invariant 11), which allows loopback `http`.
    - Why: stops forged or replayed deliveries, a leaked secret or argument in a receiver's logs, and a webhook URL from reaching internal hosts.
26. The tracker is operator-configured and read-only. `TRACKER_SERVERS` entries pass the hosted URL policy at startup (a bad entry stops startup), the list ships empty, `/tracker` and `/tracker.rss` are unauthenticated and show tool names and field-level definition changes only, and an unreachable poll stores a reason code, never raw error text. Its history is operator-level, not workspace data, and is capped per server.
    - Why: stops a visitor from steering the host's requests, and keeps upstream error text out of a public page.
