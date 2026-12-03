# Console
`uninvited ui` starts a local web console for your own gateway config: upstream servers, tool approvals, invitations, the Kiro entry, usage, and live events. It is not the [scenario dashboard](scenarios.md).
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
- **Invitations**: create, narrow, list, and revoke (tools are entered one per line as `alias/tool` or `alias__tool`; both mean the same tool), using the same functions as `invite` and `narrow`. The text of a new invitation is shown once, in the creation dialog, and is discarded when it closes. The registry (`.uninvited/console/invitations.json` beside the config) holds metadata only. "Keep this token" writes the text to `tokens.json`; narrowing an invitation you did not keep needs you to paste its text. Revoking marks the invitation and its registered descendants revoked.
- **Connect**: the stdio and `serve --http` entries for Kiro with placeholder tokens, each with a copy button. Paste them into `.kiro/settings/mcp.json` yourself; the console never writes there.
- **Live**: audit history plus a live stream. The live stream needs a running `serve --http` gateway and its URL; enter it (and its session, if you set `UNINVITED_SESSION`) in the tab. The console mints its own `uninvited__events` invitation for this and never returns it. Events carry kind, time, server alias, tool name, and reason code only.
- **Usage**: stored call counts against `--max-calls` for each budgeted invitation.

Limits:
- Config edits (servers, mappings) reach a running gateway only after you restart it. Lock, revocation, and usage files are read on use.
- No TLS, and the page is plain `http` on loopback. The trust model is the same machine and the same user: anyone who can read your shell history, process list, or files as you can already read the config and the root key directory. The console secret and session only keep other local web pages and other processes without the URL out.
- The root private key stays in `~/.uninvited/`. The console never returns, logs, or writes it elsewhere. `tokens.json` is restricted to the current user (mode 0600 on POSIX, an `icacls` ACL on Windows). Any process running as you can still read it, so keep a token only if you accept that.
- The accessibility tests run axe at 375 px and 1280 px widths in a simulated DOM (happy-dom under Vitest), not a real browser. It has no layout engine or rendered colors, so contrast, overflow, and real-browser behavior are not checked.
- It manages one local workspace only. It is not a hosted console and has no users or roles.
