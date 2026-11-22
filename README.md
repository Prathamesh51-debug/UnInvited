# UnInvited

UnInvited is an MCP security gateway that blocks a tool call if the tool has changed since you approved it, or if the caller's invitation (a capability token that agents can narrow but never widen) doesn't cover the call.

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. Your AI agents should work the same way.

Live demo: [uninvited.onrender.com](https://uninvited.onrender.com) (scripted scenarios in a sandbox; the free instance may take a minute to wake).

## Status

- Day 1 sets up the project foundation: the pnpm workspace, the `@uninvited/core` package, CI, Kiro steering files and hooks, and throwaway spikes that try out Biscuit capability tokens and the MCP TypeScript SDK.
- The spikes confirmed Biscuit (`@biscuit-auth/biscuit-wasm` 0.6.0) and the MCP TypeScript SDK v2 (2.4.0) work on this stack.
- Not functional yet. The gateway itself comes in later tasks.
- Requires Node 24.11.1 or later and pnpm 10.34.9. Corepack provides that pnpm version through the `packageManager` field in `package.json`.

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
## Non-goals and limitations

- No information-flow control. An allowed read can still leak data through the agent, because UnInvited checks which calls are made, not where the results go.
- Remote code fetched at runtime is not pinned. A server can change its behavior without changing its tool definition, and the fingerprint only covers the definition.
- `shell` is not protected. The write hook guards Kiro's `write` tool only, and a shell command can write any file the hook would block.
- The invitation token is visible in argv and in the environment to the local process owner.
- The dashboard runs scripted agents in a sandbox, not real agents.
- UnInvited is not a sandbox or container runtime, does not inspect prompts or model output for prompt injection, and proxies tool traffic only (no resources, prompts, sampling, or elicitation). It is local only and not an identity provider.

## Kiro

This project is built with [Kiro](https://kiro.dev) for the Kiroween 2026 hackathon. The `.kiro/` folder holds its specs, steering files, and hooks.

## License

MIT. See [LICENSE](LICENSE).
