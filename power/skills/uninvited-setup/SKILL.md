---
name: uninvited-setup
description: Set up the UnInvited MCP gateway in Kiro. Build it, approve tools, mint an invitation, set the environment, and restart the MCP server.
---

# UnInvited setup

UnInvited checks every `tools/call` twice: the tool must match its approval in `uninvited.lock`, and your invitation (a Biscuit capability token) must cover the call. Anything else is denied.

Run these in the UnInvited repo. `UNINVITED_HOME` is the repo folder.

1. Build: `pnpm install`, then `pnpm -r build`.
2. Create a starter config if you have none: `node packages/gateway/bin/uninvited.mjs init`. It prints an MCP entry and writes `uninvited.config.json`.
3. Approve each upstream server's tools: `node packages/gateway/bin/uninvited.mjs approve crypt`, then the same for `mail`.
4. Mint an invitation: `node packages/gateway/bin/uninvited.mjs invite --tools crypt__read_file --prefix /case/42/ --expires 1d`.
5. Set the environment: `UNINVITED_HOME` (repo folder), `UNINVITED_CONFIG` (absolute path of `uninvited.config.json`), and `UNINVITED_TOKEN` (the invitation from step 4).
6. Restart the MCP server in Kiro so it reads the new environment.

Agents cannot write `.kiro/settings/`. Paste any MCP entry into `.kiro/settings/mcp.json` by hand.

## Write hook

The write hook is separate from this Power. It is `.kiro/hooks/uninvited-write-guard.json`, ships disabled, and uses its own invitation for `kiro__write`. It guards the `write` tool only, not `shell`: a shell command can write any file the hook would block.
