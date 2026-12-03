# UnInvited

UnInvited is an MCP security gateway that blocks a tool call if the tool has changed since you approved it, or if the caller's invitation (a capability token that agents can narrow but never widen) doesn't cover the call.

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. Your AI agents should work the same way.

**Live site:** [uninvited.onrender.com](https://uninvited.onrender.com) (scripted replay of five scenarios; the free instance may take a minute to wake).

## What it blocks

Every `tools/call` must pass two checks: tool identity (fingerprint and server match `uninvited.lock`) and authority (a Biscuit invitation that covers the tool and resource). Anything else is denied.

The attack suite runs 52 named cases against the real gateway code with no network: 52 match their declared result and 0 mismatch. 45 are blocked, 2 are allowed controls, and 5 are documented expected misses that the gateway does not stop (an allowed read that leaks data downstream, a shell command that bypasses the write hook, a tool approved after a person accepted a scanner finding, a base64-encoded secret, a link the model writes itself). Full table: [docs/attack-results.md](docs/attack-results.md).

## Try it

Node 24.11.1 or later. Run from the repo root in PowerShell.

```powershell
node scripts/setup.mjs                                  # install, build, starter config, approve demo servers, mint a demo invitation
pnpm --filter @uninvited/dashboard build:console; node packages/gateway/bin/uninvited.mjs ui   # local console on 127.0.0.1
pnpm attack-suite                                       # run the attack suite, rewrite docs/attack-results.md
```

## Use with Kiro

`setup.mjs` prints the `mcp.json` entry for Kiro; paste it into `.kiro/settings/mcp.json` by hand. The steps, the optional write hook, per-task invitations, and the Kiro Power are in [docs/usage.md](docs/usage.md#use-with-kiro) and [docs/kiro-demo.md](docs/kiro-demo.md). The `.kiro/` folder holds this project's specs, steering files, and hooks.

## Limits

- No information-flow control: an allowed read can still leak data through the agent.
- The write hook guards Kiro's `write` tool only; `shell` is not protected.
- Remote code is not pinned, and local remote-upstream checks have no private-address blocklist.
- The live site runs scripted agents; hosted self-serve mode is on only when the deployment enables it.

All limits: [docs/limits.md](docs/limits.md).

## More docs

| Topic | File |
|---|---|
| What is real vs scripted, what it does, try-it | [docs/overview.md](docs/overview.md) |
| CLI usage: Kiro setup, write hook, per-task invitations, invitations, narrowing rules, revocation, remote upstreams, serving over HTTP | [docs/usage.md](docs/usage.md) |
| Local console (`uninvited ui`) | [docs/console.md](docs/console.md) |
| Human approval gate | [docs/approval.md](docs/approval.md) |
| Hosted mode | [docs/hosted.md](docs/hosted.md) |
| Scripted scenarios and dashboard | [docs/scenarios.md](docs/scenarios.md) |
| Webhooks, `diff --ci`, tracker | [docs/change-watch.md](docs/change-watch.md) |
| Non-goals and limitations | [docs/limits.md](docs/limits.md) |
| Where it fits (diagrams) | [docs/where-it-fits.md](docs/where-it-fits.md) |
| Response guards (taint, secrets, hidden text, links) | [docs/response-guards.md](docs/response-guards.md) |
| Real upstream (filesystem server) | [docs/real-upstream.md](docs/real-upstream.md) |
| Deploy (Docker, Fly.io, Render) | [docs/deploy.md](docs/deploy.md) |
| Kiro demo and manual checklist | [docs/kiro-demo.md](docs/kiro-demo.md) |

## License

MIT. See [LICENSE](LICENSE).
