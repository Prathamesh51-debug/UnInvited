# Post drafts

Drafts for the Kiroween 2026 submission. Facts come from `README.md` and `docs/kiro-writeup.md`. Spots that need the author's own voice or experience are marked `TODO(author):`. Nothing here has been published.

## Blog draft

Title: UnInvited: an MCP gateway that checks the tool and the invitation on every call

*This post is written for the Kiroween 2026 hackathon, Frankenstein category.*

TODO(author): one or two sentences in your own words on why you built this and what you were worried about when agents call tools.

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. UnInvited applies the same rule to AI agents that call tools over MCP, the Model Context Protocol.

### What it does

UnInvited is an MCP security gateway. It sits between an agent and the tool servers and runs two checks on every `tools/call`.

1. **Tool identity.** The gateway fingerprints each tool definition and records the approved fingerprint and server identity in `uninvited.lock`. If a tool changed after you approved it, the call is blocked and the dashboard shows "Not who you invited".
2. **Authority.** The caller must hold an invitation, which is a Biscuit capability token. An agent can narrow an invitation before passing it on, by limiting tools, path prefix, expiry, argument values, a UTC time window, or a call budget. It cannot widen one. Revoking a token also denies every token narrowed from it.

Both checks must pass. A tool that is unmapped, unapproved, or unknown to the gateway is denied by default. The gateway proxies tool traffic only, so it does not inspect prompts or model output, and it does not guard shell commands.

### What is live and what is local

The live site at https://uninvited.onrender.com is a scripted sandbox. It replays five scenarios: legitimate delegation, an escalation attempt, path traversal, a changeling swap, and a stale token after a swap. The agents in those scenarios are scripted. The gateway, the Biscuit invitations, and the demo upstream servers are the real code, started for each run. The free instance can take a minute to wake.

The live site cannot connect to your servers or mint invitations for you. The product runs on your machine. The CLI has `approve`, `invite`, `narrow`, `check`, and `revoke`. `serve` runs the gateway as a stdio MCP server for Kiro, and `serve --http` serves it over HTTP. `uninvited ui` starts a console bound to `127.0.0.1` for managing servers, tool approvals, invitations, usage, and live events. A hosted self-serve mode is not built.

### How Kiro was used

The project has 12 specs, and 11 of them followed the design-first workflow, with design, then requirements, then tasks. Four steering files hold the product terms, the stack and decision records, 17 security invariants, and test conventions. A `PreTaskExec` hook asks for one journal entry per spec task, and `docs/kiro-journal/` holds them. A Kiro Power in `power/` carries the gateway entry and a setup skill, and an optional `PreToolUse` hook guards Kiro's `write` tool. That hook ships disabled and does not cover shell.

Property-based tests with fast-check cover the core combiner, narrowing, and transport parity. The journal records several test-side findings from them. The bugs it records in the product include a Render deploy that crashed on a missing package, and argument rules that denied every call because the gateway did not pass argument values to the authority check.

TODO(author): say in your own words what Kiro did well and badly on this project, and one decision you made against its proposal. The repo records only one override, on call budgets.

### Limits

Remote `http` upstreams have no TLS handling in the gateway and no private-address blocklist, so do not point it at untrusted config. Argument rules compare ASCII case only and do not detect look-alike characters. The README lists the rest.

### Try it

Open https://uninvited.onrender.com, pick a scenario, and step through it. To run the real product, clone the repository, run `pnpm install` and `pnpm -r build`, then `node packages/gateway/bin/uninvited.mjs ui`. The repository is MIT licensed.

TODO(author): add the repository link after the repo is public.

## Social draft

TODO(author): add your own voice if you want it. Any edit must keep the post at 279 characters or fewer, starting with the hashtag.

```text
#KiroweenHackathon26 UnInvited is an MCP gateway that blocks a tool call if the tool changed since approval or the invitation doesn't cover it. The live site replays scripted scenarios; the console runs locally. https://uninvited.onrender.com
```
