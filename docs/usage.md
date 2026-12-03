# Usage: Kiro setup, invitations, upstreams, HTTP

This page holds the CLI and Kiro setup sections moved out of the README. The Kiro section is first.

## Use with Kiro
The gateway runs as a stdio MCP server and proxies the demo servers `crypt` and `mail` named in `uninvited.config.json`. Tools that are not approved, or that changed since approval, are hidden and blocked with "Not who you invited". The full demo and a manual checklist are in [docs/kiro-demo.md](kiro-demo.md).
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
- The fields Kiro passes to `PreTaskExec` and `PostTaskExec` (task id, task text) are unverified. When the hook cannot identify the task, it writes the state `unlocated` and the guard blocks every write. Checklist steps are in [docs/kiro-demo.md](kiro-demo.md).
- Only one task is active at a time. A new start revokes the previous task's invitation.
- The task text sets the scope. A file named in a task widens to its parent directory. Review the scope before the task runs.

**1. Review the scope.** This reads no key, writes no file, and mints nothing. Exit 0 means a non-empty scope, 1 an empty scope, 2 bad input (unreadable file or unknown task id):
```powershell
node packages/gateway/bin/uninvited.mjs task-scope .kiro/specs/<spec>/tasks.md <taskId> [--json]
```
The scope comes from backticked relative paths and `_Files:_` items in the task. If the task names none, it falls back to the spec's `_Packages:_` lines. A non-empty scope always includes `/docs/kiro-journal/`. The preview and signer use the same limit of 16 prefixes and report when the scope was truncated. Paths under `/.kiro/settings/`, `/.git/`, and `/.uninvited/`, and any path that contains one of them, are rejected and listed with a reason.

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
- Put it in the `mcp.json` server entry as `"env": { "UNINVITED_TOKEN": "<token>" }`. For a token minted with `--session <id>`, add the same `"UNINVITED_SESSION": "<id>"`. The setup command accepts `--session <id>` and puts that ID in its printed MCP entry. If you mint with a custom `--key-dir`, setup also includes the corresponding gateway argument.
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
