# UnInvited

UnInvited is an MCP security gateway that blocks a tool call if the tool has changed since you approved it, or if the caller's invitation (a capability token that agents can narrow but never widen) doesn't cover the call.

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. Your AI agents should work the same way.

## Status

- Day 1 sets up the project foundation: the pnpm workspace, the `@uninvited/core` package, CI, Kiro steering files and hooks, and throwaway spikes that try out Biscuit capability tokens and the MCP TypeScript SDK.
- The spikes confirmed Biscuit (`@biscuit-auth/biscuit-wasm` 0.6.0) and the MCP TypeScript SDK v2 (2.4.0) work on this stack.
- Not functional yet. The gateway itself comes in later tasks.
- Requires Node 24.11.1 or later and pnpm 10.34.9. Corepack provides that pnpm version through the `packageManager` field in `package.json`.

## Use with Kiro
The gateway runs as a stdio MCP server and proxies the demo servers `crypt` and `mail` named in `uninvited.config.json`. Tools that are not approved, or that changed since approval, are hidden and blocked with "Not who you invited".
1. Build everything: `pnpm -r build`.
2. Approve each server (this starts it once and pins its identity and tools into `uninvited.lock`):
   ```powershell
   node packages/gateway/bin/uninvited.mjs approve crypt
   node packages/gateway/bin/uninvited.mjs approve mail
   ```
3. Copy this entry into `.kiro/settings/mcp.json` by hand. Agents cannot write `.kiro/settings/`, so no task does it for you. If the relative path fails on your machine, use absolute paths.
   ```json
   { "mcpServers": { "uninvited": { "command": "node",
     "args": ["packages/gateway/bin/uninvited.mjs", "serve", "--config", "uninvited.config.json"] } } }
   ```
4. Restart MCP in Kiro (or the session). Check state any time with `node packages/gateway/bin/uninvited.mjs status`.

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
## Kiro

This project is built with [Kiro](https://kiro.dev) for the Kiroween 2026 hackathon. The `.kiro/` folder holds its specs, steering files, and hooks.

## License

MIT. See [LICENSE](LICENSE).
