# UnInvited

UnInvited is an MCP security gateway that blocks a tool call if the tool has changed since you approved it, or if the caller's invitation (a capability token that agents can narrow but never widen) doesn't cover the call.

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. Your AI agents should work the same way.

**Live site:** [uninvited.onrender.com](https://uninvited.onrender.com). The free instance may take a minute to wake.

## What is real and what is scripted

- **The live site is a replay.** It runs five scripted scenarios (legitimate delegation, escalation attempt, path traversal, changeling swap, stale token after swap) in a sandbox. The agents in those scenarios are scripted. The gateway, the Biscuit invitations, and the upstream demo servers they call are the real code, started per run.
- **The product runs locally today.** Use the CLI (`approve`, `invite`, `narrow`, `check`, `revoke`), `serve` as a stdio MCP server for Kiro, `serve --http`, or the `uninvited ui` console, which binds to `127.0.0.1`.
- **Hosted self-serve mode exists in the code, and is on only when the deployment sets `HOSTED_MODE=1` and `UNINVITED_MASTER_KEY`.** Without both, the server serves only the scripted scenarios. This README does not claim that https://uninvited.onrender.com currently runs hosted mode; check whether its root page offers "create workspace". See [Hosted mode](#hosted-mode).

## What it does

Both checks run on every `tools/call`. A call that fails either one, or that the gateway does not recognize, is denied.
- **Tool identity.** The tool's fingerprint and server identity must match the approval pinned in `uninvited.lock`. A mismatch shows "Not who you invited".
- **Authority.** The caller's invitation (a Biscuit token) must cover the tool and resource. Holders can narrow an invitation but never widen it. Rules: tools, path prefix, fingerprint, expiry, argument values and suffixes, UTC time window, and call budgets.
- **Revocation.** `revoke` denies a token and every token narrowed from it.
- **Transports.** `serve` speaks stdio. `serve --http` serves `POST /mcp` and a `GET /events` stream. Remote `http` upstreams are supported, with no TLS and no private-address blocklist.
- **Console.** `uninvited ui` manages one local workspace: servers, tool approvals, invitations, usage, and live events.
- **Limits.** It guards tool traffic only, not shell commands, prompts, or model output. See [Non-goals and limitations](#non-goals-and-limitations).

## Try it

1. Open the [live site](https://uninvited.onrender.com), pick a scenario, and step through it. Each denial shows its reason.
2. To run the real product, install and build (Node 24.11.1 or later; Corepack provides pnpm 10.34.9 through the `packageManager` field):
   ```powershell
   $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
   pnpm install
   pnpm -r build
   pnpm --filter @uninvited/dashboard build:console
   node packages/gateway/bin/uninvited.mjs ui
   ```
   The last command prints one URL on 127.0.0.1. Open it in a browser. [Console](#console) has the details.
3. To use it from Kiro, follow [Use with Kiro](#use-with-kiro).

## Use with Kiro
The gateway runs as a stdio MCP server and proxies the demo servers `crypt` and `mail` named in `uninvited.config.json`. Tools that are not approved, or that changed since approval, are hidden and blocked with "Not who you invited". The full demo and a manual checklist are in [docs/kiro-demo.md](docs/kiro-demo.md).
1. Build everything:
   ```powershell
   $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
   pnpm install
   pnpm -r build
   ```
2. Create the starter config, or keep the `uninvited.config.json` in this repo. `init` writes the file only if it does not exist (`--force` replaces it, `--config <path>` picks another path), prints the `mcp.json` entry on stdout, and puts the explanation on stderr. It creates no keys and prints a placeholder instead of a token:
   ```powershell
   node packages/gateway/bin/uninvited.mjs init
   ```
3. Approve each server (this starts it once and pins its identity and tools into `uninvited.lock`):
   ```powershell
   node packages/gateway/bin/uninvited.mjs approve crypt
   node packages/gateway/bin/uninvited.mjs approve mail
   ```
4. Mint an invitation for one tool and one folder (the first run creates the root key in `~/.uninvited/`):
   ```powershell
   node packages/gateway/bin/uninvited.mjs invite --tools crypt__read_file --prefix /case/42/ --expires 1d
   ```
5. Copy the entry into `.kiro/settings/mcp.json` by hand. Agents cannot write `.kiro/settings/`, so neither `init` nor any task does it for you. Replace the placeholder with the invitation from step 4 in `UNINVITED_TOKEN`. If the relative path fails on your machine, use absolute paths.
   ```json
   { "mcpServers": { "uninvited": { "command": "node",
     "args": ["packages/gateway/bin/uninvited.mjs", "serve", "--config", "uninvited.config.json"],
     "env": { "UNINVITED_TOKEN": "<invitation from step 4>" } } } }
   ```
6. Restart MCP in Kiro (or the session). Check state any time with `node packages/gateway/bin/uninvited.mjs status`.

The folder `power/` is a Kiro Power with the same entry and a setup skill. Import it from the Powers panel with Add Custom Power, then Import power from a folder.

### Write hook
The optional hook `.kiro/hooks/uninvited-write-guard.json` checks Kiro's `write` tool against a separate write invitation. It guards `write` only, not shell: a shell command can write any file the hook would block. It ships with `"enabled": false`, because with no write invitation it blocks every write.
1. Mint a write invitation and save it where the hook looks (`.uninvited/` is git-ignored):
   ```powershell
   New-Item -ItemType Directory -Force .uninvited | Out-Null
   node packages/gateway/bin/uninvited.mjs invite --tools kiro__write --prefix /src/ --expires 1h | Set-Content -NoNewline .uninvited/write-token
   ```
   The hook also reads the token from `UNINVITED_WRITE_TOKEN`.
2. Change `"enabled": false` to `true` in `.kiro/hooks/uninvited-write-guard.json` (or enable it in the Kiro hooks panel).
3. A write outside the prefix, a path with `..`, or a path outside the workspace is blocked, and Kiro shows the reason.

### Per-task invitations
Two more hooks run a Kiro spec task under its own write invitation. `PreTaskExec` mints an invitation for `kiro__write` narrowed to the paths the task text names. The write guard then allows writes only inside those paths. `PostTaskExec` revokes the invitation. Both hooks and the guard ship with `"enabled": false`.

**Limits.**
- Shell is not guarded (security invariant 9). The guard covers Kiro's `write` tool only, not shell: a shell command can write any file the guard blocks.
- The fields Kiro passes to `PreTaskExec` and `PostTaskExec` (task id, task text) are unverified. When the hook cannot identify the task, it writes the state `unlocated` and the guard blocks every write. Checklist steps are in [docs/kiro-demo.md](docs/kiro-demo.md).
- Only one task is active at a time. A new start revokes the previous task's invitation.
- The task text sets the scope. A file named in a task widens to its parent directory. Review the scope before the task runs.

**1. Review the scope.** This reads no key, writes no file, and mints nothing. Exit 0 means a non-empty scope, 1 an empty scope, 2 bad input (unreadable file or unknown task id):
```powershell
node packages/gateway/bin/uninvited.mjs task-scope .kiro/specs/<spec>/tasks.md <taskId> [--json]
```
The scope comes from backticked relative paths and `_Files:_` items in the task. If the task names none, it falls back to the spec's `_Packages:_` lines. A non-empty scope always includes `/docs/kiro-journal/`. Paths under `/.kiro/settings/`, `/.git/`, and `/.uninvited/`, and any path that contains one of them, are rejected and listed with a reason.

**2. Enable the hooks.** Change `"enabled": false` to `true` in each file, or enable them in the Kiro hooks panel:
- `.kiro/hooks/uninvited-write-guard.json` (`PreToolUse`, runs `scripts/hooks/guard-write.mjs`)
- `.kiro/hooks/uninvited-task-start.json` (`PreTaskExec`, runs `scripts/hooks/task-start.mjs`)
- `.kiro/hooks/uninvited-task-end.json` (`PostTaskExec`, runs `scripts/hooks/task-end.mjs`)

The start hook finds the task from the event fields, then from `UNINVITED_TASK` (`<tasks.md path>#<taskId>`), then from the single `- [-]` task under `.kiro/specs/*/tasks.md`. It always exits 0 and prints the scope, never the token.

**3. Or run the commands by hand.** `task-start` saves the invitation in `.uninvited/task-token` (owner-only) and the status in `.uninvited/task-state.json` (no token text). Defaults: expiry `30m` (at most `4h`) and `--max-calls 100` (at most 1000). Larger values exit 2. Exit codes: 0 minted, 1 empty scope (no invitation), 2 bad input, 3 key store, Biscuit, or file error.
```powershell
node packages/gateway/bin/uninvited.mjs task-start .kiro/specs/<spec>/tasks.md <taskId> --expires 1h --max-calls 200
node packages/gateway/bin/uninvited.mjs task-end
```
`task-end` revokes the invitation, deletes the token file, and sets the state to `ended`. It prints `no active task` and exits 0 when none exists. If `PostTaskExec` never fires, the invitation expires on its own and the next `task-start` revokes it.

**Widening the scope.** An empty scope blocks every write. Do one of these:
- Name the path in the task text, as an item under `_Files:_` or in backticks, and restart the task.
- Allow the whole workspace for one task. The guard still blocks the protected paths, and the expiry and call budget still apply:
  ```powershell
  node packages/gateway/bin/uninvited.mjs task-start .kiro/specs/<spec>/tasks.md <taskId> --workspace-wide
  ```

The guard checks each write with `check <token> kiro__write <path> --config uninvited.config.json --spend`. `--spend` charges the call budget after an ALLOW, prints `DENY budget` and exits 1 when it is used up, and exits 3 on a usage store error. Without `--spend`, `check` is unchanged.

### Invitations (authority check)
Every call must also be covered by an invitation (Biscuit token). With no token the gateway denies the call (`token_missing`).
- Mint a token. The first run creates the root key in `~/.uninvited/`; the token is printed on stdout:
  ```powershell
  node packages/gateway/bin/uninvited.mjs invite --tools crypt__read_file --prefix /case/42/ --expires 1h
  ```
- Put it in the `mcp.json` server entry as `"env": { "UNINVITED_TOKEN": "<token>" }`. Optionally add `"UNINVITED_SESSION": "<id>"` too. Setup no longer prints the session ID, so a token minted with `--session <id>` only works if you set the same ID there.
- Narrow a token with `narrow <token> --tools ... --prefix ... --expires 30m`, and test it with `check <token> crypt__read_file /case/42/notes.md` (prints `ALLOW` or `DENY <reason>`).
- For an identity-only demo (pinning without invitations), set `"authority": "off"` in `uninvited.config.json`.
- The `resources` mapping in `uninvited.config.json` says which argument holds the resource path for each tool (for example `crypt.read_file` uses `path`). A tool with no mapping is denied.
- A token passed on the command line is visible in the process list and shell history. That is acceptable for a local demo.
- Demo of default deny: with a token that covers only `crypt__read_file`, a call to `mail__send_export` is denied, even though the tool is approved.

### Narrowing rules
Besides `--tools`, `--prefix`, `--fingerprint`, and `--expires`, `invite` and `narrow` take these rules. Each one can only remove authority from the parent token.
- `--arg name=value` (repeatable): the call's top-level string argument `name` must equal one of the given values.
- `--arg-suffix name=suffix` (repeatable): the argument must end with the suffix. The comparison lowercases ASCII letters first, so `Foo@Example.COM` matches `@example.com`.
- `--window HH:MM-HH:MM`: the call must happen inside this UTC time-of-day range. An end earlier than the start spans midnight. Start and end must differ.
- `--max-calls N` or `--once` (not both): a call budget. The gateway counts calls per block of the token chain, so a narrowed child can never spend more than any ancestor's budget, and minting new children does not reset a parent's count. Counters are files under `usageDir` (default `.uninvited/usage`).
- `check <token> <tool> <path> --arg name=value` tests argument rules. `check` does not spend or predict budgets. With `--config` it also honors revocation.

Example: `invite --tools mail__send_export --prefix /case/42/ --arg-suffix to=@example.com --window 09:00-17:00 --once`.

Argument rules read only top-level string arguments. A value with a NUL or control character is denied. They cover ASCII case only: there is no Unicode normalization (NFC) and no look-alike (homoglyph) detection, so a visually similar non-ASCII character does not match an ASCII rule, and a rule written with such characters matches only those exact characters.

### Revocation
`revoke <token|revocation-id> [--config <path>]` writes to `<revocationDir>/revoked.txt` (default `.uninvited/revoked.txt`). The argument is a token, which revokes that token's last block, or a bare id of 128 hex characters. Revoking any block id denies every token that contains that block, so descendants die with it while the parent and siblings stay valid. The running gateway re-reads the file on each call, so no restart is needed. If the file cannot be read, calls are denied. The command prints the revoked id, not the token.

### Remote (`http`) upstreams
A server entry with `"transport": "http"` and a `url` is connected with the MCP Streamable HTTP client. Optional `headers` values may be literal or `env:NAME`, which is read from the environment at connect time. A missing variable fails the connection, and resolved values are never logged or put in events or the audit log.
```json
{ "alias": "docs", "transport": "http", "url": "https://tools.example.com/mcp", "headers": { "authorization": "env:DOCS_API_AUTH" } }
```
- The default URL policy allows `https`, and `http` only for loopback hosts (`127.0.0.1`, `::1`, `localhost`). It rejects URLs with userinfo. Connect timeout is 5 s, response timeout 30 s, and responses over 8 MiB are discarded.
- Not covered: the policy does not block private, link-local, or cloud-metadata addresses, and a DNS name that resolves to one is accepted over `https`. Redirects and DNS rebinding are not examined. Do not point the gateway at untrusted config.
- A remote server is pinned by its URL and tool fingerprints only. Its code is not pinned, so it can change behavior without changing a tool definition.

### Serving over HTTP
```powershell
node packages/gateway/bin/uninvited.mjs serve --http [--port 8787] [--host 127.0.0.1] --config uninvited.config.json
```
`--port` and `--host` fall back to `PORT` and `HOST`, then to 8787 and `127.0.0.1`. Binding off loopback needs `ALLOWED_HOSTS` (comma-separated), or the gateway refuses to start. `Host` and `Origin` are always validated. Once bound, one JSON line with the port goes to stdout.
- `POST /mcp` is stateless Streamable HTTP: each request is handled on its own. `GET /mcp` and `DELETE /mcp` return 405, and there is no server-initiated stream. A client that sees a tool change must list tools again, because it gets no `tools/list_changed` notification.
- The invitation travels as `Authorization: Bearer <invitation>`. The session binding comes from `UNINVITED_SESSION` or a per-process random value, not from the HTTP connection.
- Limits: 4 MiB request body, and a per-address rate limit that returns 429. The address is the socket peer, so behind a proxy all clients share one limit.
- `GET /events` streams gateway events as server-sent events (kind, time, server alias, tool name, reason code; never arguments or token text). It needs an invitation that covers the reserved tool `uninvited__events` on `/events/`, bound to this gateway's session, so an ordinary tool token does not work. `?since=<ISO time>` replays retained events newer than that time. At most 16 clients and 256 KiB of buffered output per client; extra clients get 503 and a slow client is dropped.
- There is no TLS. Put it behind a TLS terminator if it leaves the machine.

## Console
`uninvited ui` starts a local web console for your own gateway config: upstream servers, tool approvals, invitations, the Kiro entry, usage, and live events. It is not the scenario dashboard below.
```powershell
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
pnpm --filter @uninvited/dashboard build:console   # once, and after UI changes; writes packages/gateway/console-ui/
pnpm --filter @uninvited/gateway build
node packages/gateway/bin/uninvited.mjs ui [--config uninvited.config.json] [--port 0]
```
- It binds `127.0.0.1` only. `--config` and `--port` are the only options (default port 0 picks a free one). `--host`, `HOST`, and `ALLOWED_HOSTS` are not accepted or read, and no browser is opened. A bad argument exits 2.
- Stdout gets one line with the address and a one-time URL ending in `#secret=...`. Open that URL yourself. The secret is in the fragment, so it never reaches the server log or a Referer header. The page exchanges it once for a session and clears the fragment. If you reload the page, the session in that tab survives. If you lose it, restart the command for a new URL.
- The secret works once. After 10 failed exchanges the server answers 429 to every exchange until restart. Sessions live in server memory for 8 hours, at most 8 at a time (the oldest is dropped). All other API routes need the session as a bearer header. Cookies are not used.
- Every request must carry a loopback `Host` with the bound port, and an `Origin`, if present, must match it. Other limits: 64 KiB bodies, a global 600 requests per 60 seconds, and 4 open live streams. The access log goes to stderr and holds only method, route template, and status.
- If `packages/gateway/console-ui/` is missing, the API still works and the page says "UI not built". The folder is git-ignored. It is built by the command above, listed in the gateway `files`, and built by `prepack`.

Tabs:
- **Servers**: list, add, remove, and refresh upstreams. Http headers must be `env:NAME` references, never literal values. Adding a stdio server first shows the command, arguments, and working directory, says it runs on this machine with your rights, and needs you to type the exact command line to confirm. Nothing starts until you refresh or list tools for a server whose identity is approved.
- **Tools**: each tool is `approved`, `new`, `changed`, or `quarantined`; changed and quarantined tools show the pinned and current fields side by side. An approval carries the fingerprint you saw and fails with `changed_since_viewed` if the tool moved since. There is a button to approve a server identity, and tool approval is refused until that is done. Each tool also has a resource mapping (which string argument holds the resource path). A tool with no mapping is denied, and the console never maps one for you.
- **Invitations**: create, narrow, list, and revoke, using the same functions as `invite` and `narrow`. The text of a new invitation is shown once, in the creation dialog, and is discarded when it closes. The registry (`.uninvited/console/invitations.json` beside the config) holds metadata only. "Keep this token" writes the text to `tokens.json`; narrowing an invitation you did not keep needs you to paste its text. Revoking marks the invitation and its registered descendants revoked.
- **Connect**: the stdio and `serve --http` entries for Kiro with placeholder tokens, each with a copy button. Paste them into `.kiro/settings/mcp.json` yourself; the console never writes there.
- **Live**: audit history plus a live stream. The live stream needs a running `serve --http` gateway and its URL; enter it (and its session, if you set `UNINVITED_SESSION`) in the tab. The console mints its own `uninvited__events` invitation for this and never returns it. Events carry kind, time, server alias, tool name, and reason code only.
- **Usage**: stored call counts against `--max-calls` for each budgeted invitation.

Limits:
- Config edits (servers, mappings) reach a running gateway only after you restart it. Lock, revocation, and usage files are read on use.
- No TLS, and the page is plain `http` on loopback. The trust model is the same machine and the same user: anyone who can read your shell history, process list, or files as you can already read the config and the root key directory. The console secret and session only keep other local web pages and other processes without the URL out.
- The root private key stays in `~/.uninvited/`. The console never returns, logs, or writes it elsewhere. `tokens.json` is restricted to the current user (mode 0600 on POSIX, an `icacls` ACL on Windows). Any process running as you can still read it, so keep a token only if you accept that.
- The accessibility tests run axe at 375 px and 1280 px widths in a simulated DOM (happy-dom under Vitest), not a real browser. It has no layout engine or rendered colors, so contrast, overflow, and real-browser behavior are not checked.
- It manages one local workspace only. It is not a hosted console and has no users or roles.

## Human approval

A third gate lets a person say yes to individual calls. It runs only after the identity check and the authority check both allow a call, so it can only subtract: it never allows a call those checks denied, and a released call is checked again before it is forwarded.

Add an `approvals` section to `uninvited.config.json`. Every field is optional.
```json
{
  "approvals": {
    "rules": [
      { "tool": "mail/send_export" },
      { "tool": "crypt/*", "resourcePrefix": "/hr/", "preview": true }
    ],
    "holdMs": 15000,
    "graceMs": 60000,
    "maxPending": 20
  },
  "approvalDir": ".uninvited/approvals"
}
```
- `tool` is `alias/tool` or `alias/*`. `resourcePrefix` is an absolute, normalized path ending in `/`, matched on whole path segments; a call whose resource cannot be read matches a prefix rule. At most 50 rules. Unknown keys, NUL characters, and out-of-range numbers are rejected.
- `holdMs` is how long the gateway holds a matching call waiting for a decision (default 15000, 1000 to 120000). `graceMs` is how long a timed-out request stays decidable (default 60000, 5000 to 300000). `maxPending` caps held and timed-out requests together (default 20, 1 to 100).
- `preview: true` shows a redacted preview of the arguments to the approver. It is off by default.
- Rules are re-read on each matching call, and a rules file that cannot be read denies the call.

How to approve:
1. Run `uninvited ui` and open the **Approvals** tab. It lists each waiting request with its server alias, tool, resource, argument names, and state, and refreshes every 2 seconds. The same tab edits the rules, the preview flag, and the three limits.
2. Choose **Allow once** or **Deny**. Allow once releases that one call. In hosted mode the same routes sit under `/api/ws/approvals` and need your workspace key as the bearer.

What the agent sees:
- Allow once: the call is forwarded and returns the tool's result. The gateway checks both gates again and compares the tool fingerprint first; a changed tool is denied with `approval_stale`.
- No decision within `holdMs`: the call is denied with `approval_timeout`. The text names the request id and says to allow it and retry. An allow within `graceMs` creates a single-use grant. The next call with the same alias, tool, fingerprint, resource, and arguments consumes it. Any other call makes a new request.
- Other denials: `approval_denied` (the approver said no), `approval_queue_full` (`maxPending` reached), `approval_aborted` (the connection dropped during the hold), `approval_unavailable` (gateway closed or restarted, or the store or rules could not be read). The text carries the alias, tool, and request id only.

Limits:
- Whether Kiro or another client stops waiting on a tool call before `holdMs` is unverified. The hold-then-retry pattern exists for that reason. A short `holdMs` is safe; a client that gives up early needs one retry.
- Local mode builds the gate only if the `approvals` key exists when `serve` starts. Adding the section to a running gateway needs a `serve` restart. Edits to rules already in the section apply without a restart.
- Holds are lost on restart. The local file store drops requests of a dead process at startup, and the hosted store is in memory per workspace, so a restart, rebuild, or expiry denies every hold.
- The preview shows at most a 4-character prefix of a string argument plus its length, and only a length for values that look like secrets or are longer than 64 characters. It still reaches the authenticated approver, so leave it off for sensitive tools. Events, audit lines, and agent-facing text never carry argument values.
- It is one approver decision per call, with no roles, no notification channel, and no multi-instance hosted deployment.

## Hosted mode

With `HOSTED_MODE=1`, the dashboard server serves a self-serve app at `/` and moves the scripted scenarios to `/watch`. A visitor gets an isolated workspace with no account. Each workspace has its own root key, lockfile, invitations, usage counters, revocations, audit rows, and gateway at `POST /mcp/<workspace id>`. Operator setup is in [docs/deploy.md](docs/deploy.md).

How to use it:
1. Create a workspace. The page shows the workspace key once. Save it now. The server keeps only a keyed hash and cannot show it again.
2. Add the built-in demo server (it runs in-process and opens no socket, with a changeling toggle), or add a remote server by `https` URL.
3. Approve the server's tools, which pins their fingerprints.
4. Map resource paths, then create an invitation and narrow it. The token text appears once, in the response that creates it. The server keeps no token text, so narrowing needs the parent token pasted in again.
5. Copy the gateway URL and the Kiro `mcp.json` entry. The entry is HTTP only and holds the literal placeholder `<invitation>`, which you replace with your token. The live view shows only your workspace's events.

Limits:
- **Data is temporary by default.** It is lost on restart or redeploy unless the operator mounts a persistent disk at `DATA_DIR` and sets `DATA_PERSISTENT=1`. The Render Free instance has no disk. The UI shows a banner while the workspace is ephemeral. Workspaces idle for 7 days are deleted.
- **The key lives in browser `localStorage`.** Any script running on the site's origin can read it. There are no accounts and no recovery: a lost key means a lost workspace. Key rotation exists and invalidates the old key.
- **Single instance.** The store is SQLite in one process, with no coordination between instances.
- **Per-IP rate limits depend on `CLIENT_IP_HEADER`.** Behind a proxy, if it is unset, every client shares the proxy's address. If it is set to a header the proxy does not overwrite, clients can spoof it.
- **Remote servers: `https` only, port 443 or 8443, no stdio.** Hosted mode starts no child process. Header values are literals, sealed at rest with AES-256-GCM under the master key, and not `env:NAME` references.
- **SSRF filter scope.** Hostnames are resolved once, every answer is checked against loopback, private, link-local, carrier-grade NAT, multicast, reserved, documentation, and cloud-metadata ranges (IPv4 and IPv6, including IPv4-mapped, 6to4, and NAT64 forms), and the connection goes to the checked address. Redirects are not followed. It cannot stop a public server from misbehaving, and it does not protect against a master key leak or a malicious operator. The operator can read the decrypted data in memory.
- Each workspace has quotas on servers, tools, invitations, and calls per minute (see deploy.md). The same two checks run on every call as in local use.

## Dashboard and scenarios
Five scripted delegation scenarios run three scripted agents through real gateways. Watch them in the dashboard or print one in the terminal.
- Scenario CLI (builds first, then prints one line per step; exit 0 ok, 1 error, 2 usage):
  ```powershell
  pnpm scenario changeling-swap
  ```
  Names: `legit-delegation`, `escalation-attempt`, `changeling-swap`, `stale-token-after-swap`, `path-traversal`.
- Dashboard locally:
  ```powershell
  pnpm --filter @uninvited/dashboard build
  pnpm --filter @uninvited/dashboard-server build
  pnpm --filter @uninvited/dashboard-server start
  ```
  Open <http://127.0.0.1:8080>. The server binds to `127.0.0.1` by default and validates `Host` and `Origin`. Binding off loopback (`HOST=0.0.0.0`) needs `ALLOWED_HOSTS` set, or the server refuses to start.
- Docker image and deploy notes: [docs/deploy.md](docs/deploy.md).
## Change-watch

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

`uninvited diff --ci --config <path>` checks every configured server against `uninvited.lock`, prints a markdown report on stdout, appends it to `$GITHUB_STEP_SUMMARY` when that variable is set, and exits 1 if any tool was added, removed, or changed, an identity is not approved, or a server is unreachable. It exits 0 only when everything matches. The composite action in [`action/`](action/README.md) runs it in a workflow. CI must be able to reach or start the configured servers.

### Tracker page and feed

When the hosted server starts with `TRACKER_SERVERS` (a JSON array of `{alias, url}`, at most 20, each checked with the hosted URL policy), it polls those servers every `TRACKER_INTERVAL_MS` (default 1 hour, 1 minute to 24 hours) and records tool-definition changes. `/tracker` shows the history with field-level diffs, and `/tracker.rss` serves it as RSS. Both are unauthenticated.

- The list ships empty and only the operator can configure it. With it empty, both routes respond with an empty state, not an error.
- Whether a given public server answers `tools/list` without authentication is not verified. A server that does not answer is recorded as unreachable.
- History is capped at 200 rows per server. Unreachable polls never change the stored snapshot.

## Non-goals and limitations

- No information-flow control. An allowed read can still leak data through the agent, because UnInvited checks which calls are made, not where the results go.
- Remote code fetched at runtime is not pinned. A server can change its behavior without changing its tool definition, and the fingerprint only covers the definition.
- `shell` is not protected. The write hook guards Kiro's `write` tool only, and a shell command can write any file the hook would block.
- The invitation token is visible in argv and in the environment to the local process owner.
- Argument rules cover ASCII case only and top-level string arguments only (see Narrowing rules). Call budgets and revocation are local files with no cross-machine coordination. A crash between counter updates can leave a call counted that did not run. Events show what happened, not who the caller was.
- In local mode, remote upstream URLs get a scheme, userinfo, and loopback-http check only, not a private-address blocklist. Hosted mode adds the stricter filter described in [Hosted mode](#hosted-mode).
- The dashboard runs scripted agents in a sandbox, not real agents.
- UnInvited is not a sandbox or container runtime, does not inspect prompts or model output for prompt injection, and proxies tool traffic only (no resources, prompts, sampling, or elicitation). It is not an identity provider: hosted workspaces are identified by a bearer key, with no accounts.

## Kiro

This project is built with [Kiro](https://kiro.dev) for the Kiroween 2026 hackathon. The `.kiro/` folder holds its specs, steering files, and hooks.

## License

MIT. See [LICENSE](LICENSE).
