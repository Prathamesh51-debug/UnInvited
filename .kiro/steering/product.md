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

## Gateway survey

Ratings are Yes, Partial, No, or Unclear. Unclear means the 30-minute survey box ended without an answer. A rated column means:

- Runtime enforcement: sits in the call path and can block an individual `tools/call`.
- Tool pinning: records an approved tool definition and detects or blocks later changes.
- Delegation: lets one agent pass part of its authority to another agent.
- Narrowing tokens: capability tokens that holders can attenuate (Biscuit, macaroons, or similar).

| Product | Summary | Runtime enforcement | Tool pinning | Delegation | Narrowing tokens | Notes | Sources |
|---|---|---|---|---|---|---|---|
| Docker MCP Gateway | Docker CLI plugin that runs catalog MCP servers in containers behind one gateway. | Partial | Partial | No | No | Runs per-profile tool allow/disable lists and interceptors; pinning covers server image digests and signatures, not tool definitions. | [README](https://github.com/docker/mcp-gateway), [security doc](https://github.com/docker/mcp-gateway/blob/main/docs/security.md) |
| Microsoft mcp-gateway | Kubernetes reverse proxy that routes and manages MCP servers with Entra ID authorization. | Partial | No | Unclear | No | Entra bearer tokens and app roles gate adapters and tools; its agent-to-subagent call is not authority passing. | [README](https://github.com/microsoft/mcp-gateway) |
| ToolHive (Stacklok) | Runs MCP servers and applies Cedar policies to each authenticated request. | Yes | Unclear | Partial | No | Cedar policies cover tool calls; no tool-definition pinning found. Delegation is admin namespace-level only. Tokens are OIDC and exchange scopes. | [Cedar policies](https://docs.stacklok.com/toolhive/concepts/cedar-policies), [namespace delegation](https://docs.stacklok.com/platform/enterprise-authz/namespace-self-service), [token exchange](https://stacklok.com/blog/using-token-exchange-with-toolhive-and-okta-for-mcp-server-to-graphql-authentication/) |
| Snyk Agent Scan | Scanner (formerly Invariant Labs mcp-scan) for agent configs, MCP servers, and skills. | No | Unclear | No | No | Rename confirmed by task brief. Current README documents scan and inspect only, no proxy mode; a local proxy there only injects Snyk credentials. | [README](https://github.com/snyk/agent-scan), [CLI reference](https://github.com/snyk/agent-scan/blob/main/docs/cli-reference.md) |

### Where UnInvited differs

ToolHive is the only product in the table with a documented per-call policy on tool calls, and Docker and Microsoft offer partial tool-level controls. None of the four uses tokens that holders can narrow: ToolHive and Microsoft rely on OIDC or Entra identity tokens. Docker pins server images by digest, but no surveyed product was found to pin tool definitions as `uninvited.lock` does. UnInvited combines a fingerprint check with a narrowable Biscuit invitation on every `tools/call`; the Unclear cells mean that combination was not confirmed or ruled out elsewhere.

## Non-goals

- Not a sandbox or container runtime; not an OS-level shell guard.
- Does not protect Kiro's shell tool; the PreToolUse hook guards write only.
- Does not inspect prompts or model output for prompt injection.
- Proxies tool traffic only; no MCP resources, prompts, sampling, or elicitation.
- The local `uninvited ui` console is single-user. Hosted mode (`HOSTED_MODE=1`) gives each visitor an isolated workspace behind a bearer key, with https-only remote upstreams, no stdio, and no accounts, recovery, or multi-instance deployment. Its data is lost on restart unless the operator mounts a disk. Not an identity provider. The gateway can serve HTTP and connect to remote upstreams, with the limits in the README (no TLS, no private-address blocklist).

## Hackathon context

- Kiroween 2026, Frankenstein category.
- Due 2026-12-04 at 14:00 PT. The submission target is 2026-12-03.
- Built solo by a college undergraduate, so it targets Best Student Project: Frankenstein.
- At submission the repo must be public, under the MIT license, with `.kiro/` committed.
