# Overview and try-it

This page holds the sections moved out of the README: what is real, what the gateway does, and how to try it.

## What is real and what is scripted

- **The live site is a replay.** It runs five scripted scenarios (legitimate delegation, escalation attempt, path traversal, changeling swap, stale token after swap) in a sandbox. The agents in those scenarios are scripted. The gateway, the Biscuit invitations, and the upstream demo servers they call are the real code, started per run.
- **The product runs locally today.** Use the CLI (`approve`, `invite`, `narrow`, `check`, `revoke`), `serve` as a stdio MCP server for Kiro, `serve --http`, or the `uninvited ui` console, which binds to `127.0.0.1`.
- **Hosted self-serve mode exists in the code, and is on only when the deployment sets `HOSTED_MODE=1` and `UNINVITED_MASTER_KEY`.** Without both, the server serves only the scripted scenarios. This README does not claim that https://uninvited.onrender.com currently runs hosted mode; check whether its root page offers "create workspace". See [Hosted mode](hosted.md).

## What it does

Both checks run on every `tools/call`. A call that fails either one, or that the gateway does not recognize, is denied.
- **Tool identity.** The tool's fingerprint and server identity must match the approval pinned in `uninvited.lock`. A mismatch shows "Not who you invited".
- **Authority.** The caller's invitation (a Biscuit token) must cover the tool and resource. Holders can narrow an invitation but never widen it. Rules: tools, path prefix, fingerprint, expiry, argument values and suffixes, UTC time window, and call budgets.
- **Revocation.** `revoke` denies a token and every token narrowed from it.
- **Transports.** `serve` speaks stdio. `serve --http` serves `POST /mcp` and a `GET /events` stream. Remote `http` upstreams are supported, with no TLS and no private-address blocklist.
- **Console.** `uninvited ui` manages one local workspace: servers, tool approvals, invitations, usage, and live events.
- **Limits.** It guards tool traffic only, not shell commands, prompts, or model output. Partial response guards are described in [Response guards](response-guards.md), and [Where it fits](where-it-fits.md) has the diagrams. See [Non-goals and limitations](limits.md).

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
   The last command prints one URL on 127.0.0.1. Open it in a browser. [Console](console.md) has the details.
3. To use it from Kiro, follow [Use with Kiro](usage.md#use-with-kiro).
