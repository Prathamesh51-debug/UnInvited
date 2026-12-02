---
inclusion: always
---
# UnInvited: product

Write the name as UnInvited, with a capital U and a capital I. Package and file names stay lowercase (`@uninvited/core`, `uninvited.lock`).

## Pitch

UnInvited is an MCP security gateway that blocks a tool call if the tool has changed since you approved it, or if the caller's invitation (a capability token that agents can narrow but never widen) doesn't cover the call.

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. Your AI agents should work the same way.

## The two checks

1. Tool identity: the fingerprint and server identity must match the approval pinned in `uninvited.lock`. A mismatch shows "Not who you invited".
2. Authority: a Biscuit invitation that agents can only narrow, checked on every `tools/call`.

Both checks must pass. Anything else is denied by default.

## Main new idea

Capability tokens that can only be narrowed as they pass between agents, bound to one approved version of a tool (a fingerprint), with the narrowing proven by property-based tests. Tool pinning is the basic layer underneath, not the headline.

## Glossary

| Metaphor | Technical term |
|---|---|
| invitation | capability token (Biscuit) |
| host's invitation | root token |
| narrowing the invitation | attenuation |
| "UnInvited" | denied call |
| "Not who you invited" | tool fingerprint mismatch |
| rooms in a house | resource paths: `/case/42/*` is the study, `/hr/*` is the locked cellar |

Terms added by the engine-remote-rules spec:

| Term | Meaning |
|---|---|
| Upstream_Policy | Interface that decides whether a remote (`http`) upstream URL may be connected and bounds its timeouts and response size. |
| Gateway_Event | Typed record of an allowed or denied call, quarantine, tool-list change, upstream outcome, or invitation use. It carries no arguments or token text. |
| Usage_Store | Durable per-block call counter that enforces `--max-calls` and `--once` budgets. |
| Revocation_Store | Durable list of revoked block ids; revoking one denies that token and its descendants. |
| Argument_Constraint | Narrowing rule limiting a top-level string argument to exact values (`--arg`) or a suffix (`--arg-suffix`); ASCII case only. |
| Window | Narrowing rule limiting use to a UTC time-of-day range (`--window HH:MM-HH:MM`). |

Terms added by the human-approval spec:

| Term | Meaning |
|---|---|
| Approval_Rule | Config entry naming a tool (`alias/tool` or `alias/*`) and an optional resource prefix; a matching call needs a person's decision. |
| Approval_Gate | Third check after identity and authority; it holds a matching call and can only deny or release it. |
| Pending_Request | Record of a held call: alias, tool, resource, argument names, optional preview, and state (`held` or `lapsed`). |
| Approval_Grant | Single-use release created by Allow once, bound to the exact alias, tool, fingerprint, resource, and arguments, valid for `graceMs`. |
| Request_Key | The tuple the grant is bound to; the arguments are an HMAC digest, never stored. |

The UI shows both labels, for example "Invitation (Biscuit token)".

## Honest positioning

Several parts of what UnInvited does are now common, and some related research covers the same ground as the capability-token idea. This section states what is shared, what is related, and what UnInvited adds. Sources were summarized, not quoted, and were not independently re-tested.

### What is now common

Pinning an approved tool definition and flagging a later change (a "rug pull") is widely described as a standard gateway control. [This MCP gateway versus registry guide](https://nhimg.org/mcp-gateway-vs-mcp-registry-guide) is one example. UnInvited's identity check is in that family, and it does not claim to be the first. Per-call policy, allow lists, and approval prompts are also common gateway features.

### Related research and direction

- **AIP** ([arXiv 2603.24775](https://arxiv.org/pdf/2603.24775)) and **AgentCap** ([arXiv 2611.00729](https://arxiv.org/html/2611.00729)) are papers on agent capabilities that holders can attenuate when delegating. They cover the same broad idea as the invitation. UnInvited is a shipped MCP gateway, not a protocol proposal, and it does not claim the idea is new.
- **MCP roadmap direction.** [One roadmap commentary](https://aminrj.com/posts/mcp-agent-identity-not-the-agent/) describes the expected path as token exchange, DPoP (proof-of-possession tokens), and workload identity. Those approaches usually need an authorization server. UnInvited does not implement them and does not replace them.

### What UnInvited adds

- It is shipped and property-tested: the claim that a narrowed invitation never allows more than its parent is checked by fast-check properties, not only by examples.
- Attenuation is offline. A holder narrows a Biscuit invitation locally, and no authorization server is involved.
- An invitation is bound to approved tool fingerprints. A call must pass both the identity check and the authority check.
- Narrowing is available in-band: an agent calls the gateway's reserved `uninvited__narrow` tool over its existing MCP connection and gets back a narrower invitation.
- A tool-description risk scan runs at approval time and refuses high-severity findings unless the approver overrides it.
- Kiro per-task scoping mints an invitation limited to the files one spec task is expected to write.
- An attack suite runs named cases against a real in-process gateway, with a published results table that includes the misses.

### What it does not do

The non-goals below apply. It is not a sandbox, it does not guard Kiro's shell tool, it does not judge prompts or model output, and it is not an identity provider. An allowed call can still leak data the invitation lets it read, and the attack table lists that as a miss. It does not replace OAuth, token exchange, or workload identity for the people who need them.

## Frankenstein parts

UnInvited is stitched together from separate technologies:

- **Biscuit Datalog**: the invitation format and its policy language, with request values passed as template parameters.
- **MCP SDK v2**: the server and client libraries the gateway proxies through.
- **RFC 8785 canonical JSON**: the form hashed to produce tool fingerprints.
- **SQLite through `node:sqlite`**: hosted-mode storage.
- **AES-256-GCM**: sealing of hosted root keys, header values, and webhook secrets.
- **Kiro specs, steering, hooks, and the Power**: how the project was built and how it plugs into Kiro.
- **The v02 corkboard UI**: the console and dashboard look.
- **Vampire folklore**: a vampire cannot enter unless invited and can go only where the invitation allows.
## Non-goals

- Not a sandbox or container runtime; not an OS-level shell guard.
- Does not protect Kiro's shell tool; the PreToolUse hook guards write only.
- Does not judge prompts or model output for prompt injection. Results are now modified for tag characters and images (see `docs/response-guards.md`), but their meaning is not judged.
- Proxies tool traffic only; no MCP resources, prompts, sampling, or elicitation.
- The local `uninvited ui` console is single-user. Hosted mode (`HOSTED_MODE=1`) gives each visitor an isolated workspace behind a bearer key, with https-only remote upstreams, no stdio, and no accounts, recovery, or multi-instance deployment. Its data is lost on restart unless the operator mounts a disk. Not an identity provider. The gateway can serve HTTP and connect to remote upstreams, with the limits in the README (no TLS, no private-address blocklist).

## Hackathon context

- Kiroween 2026, Frankenstein category.
- Due 2026-12-04 at 14:00 PT. The submission target is 2026-12-03.
- Built solo by a college undergraduate, so it targets Best Student Project: Frankenstein.
- At submission the repo must be public, under the MIT license, with `.kiro/` committed.
