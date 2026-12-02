# Where UnInvited fits

UnInvited guards one lane: MCP tool traffic. This page shows where that lane sits, what a call goes through, how invitations narrow, and which attacks are covered. Every guard here is a partial control. Read the honest notes at the end before you rely on any of them.

## 1. The system

```mermaid
flowchart LR
  Agent[Agent]
  subgraph mcp[MCP lane: guarded by UnInvited]
    GW[UnInvited gateway]
    S1[MCP server A]
    S2[MCP server B]
  end
  subgraph other[Not guarded]
    Shell[Shell]
    Files[Direct file reads]
    Npm[npm and npx installs]
  end
  Agent -->|tools/call| GW
  GW --> S1
  GW --> S2
  Agent -.-> Shell
  Agent -.-> Files
  Agent -.-> Npm
  classDef guarded fill:#c8e6c9,stroke:#2e7d32,color:#000
  classDef open fill:#ffcdd2,stroke:#c62828,color:#000
  class GW guarded
  class Shell,Files,Npm open
```

The gateway sits between the agent and its MCP servers. The agent can still reach the shell, read files directly, and install packages. The gateway does not see those paths.

## 2. One call through the gateway

```mermaid
flowchart TD
  A[Agent tools/call] --> B[Identity check]
  B -- mismatch --> D1[DENY: Not who you invited]
  B --> C[Authority check]
  C -- not covered --> D2[DENY: UnInvited]
  C --> S[Secret guard]
  S -- secret found --> D3[DENY: secret_in_arguments]
  S --> T{Taint rule}
  T -- tainted sink, deny mode --> D4[DENY: taint_sink_denied]
  T -- tainted sink, approve mode --> H[Approval: a person decides]
  T -- otherwise --> R[Approval rules, if any match]
  H -- Allow once --> F[Forward to the server]
  R --> F
  F --> U[Server result]
  U --> G1[Size limit]
  G1 --> G2[Remove hidden tag text]
  G2 --> G3[Defuse image links]
  G3 --> Z[Result to agent]
```

Each check can only deny. A step never turns a denial into an allow. The secret guard, taint rule, and link guard run only when the config turns them on. Hidden-text removal always runs. Fingerprints are computed on the original server definition, so pinning does not change.

## 3. Invitation narrowing

```mermaid
flowchart TD
  Root["Root invitation<br/>/case/*, read and write, 1 hour"]
  Child["Narrowed once<br/>/case/42/*, read only, 30 minutes"]
  Grand["Narrowed again<br/>/case/42/notes.md, read only, 5 calls"]
  Bad["Attempt to widen<br/>/hr/*"]
  Root -->|narrow| Child
  Child -->|narrow| Grand
  Child -.->|widen| Bad
  Bad --> X[DENY: every block must allow]
  classDef ok fill:#c8e6c9,stroke:#2e7d32,color:#000
  classDef no fill:#ffcdd2,stroke:#c62828,color:#000
  class Root,Child,Grand ok
  class Bad,X no
```

A holder adds rules to an invitation (a Biscuit token) and passes it on. Each added block can only restrict. A call must satisfy every block in the chain, so a narrowed invitation never allows more than its parent. Budgets are charged on every block that declares one. Revoking any block denies it and everything narrowed from it.

## 4. The attack map

```mermaid
flowchart LR
  subgraph green[Covered]
    A1[Read private data, then send it out<br/>taint rule, when configured]
    A2[Hidden tag characters in results or tool text]
    A3[Changed server code<br/>npx pin or identityDir, pinned local servers]
  end
  subgraph yellow[Partly covered]
    B1[Secret in call arguments<br/>careless leaks only]
    B2[Image links in results<br/>removed, the model's own links are not]
  end
  subgraph red[Not covered]
    C1[Shell commands]
    C2[npm install scripts]
    C3[Direct file reads outside MCP]
    C4[A server that lies in its output]
    C5[Harm inside an allowed call]
    C6[Links the model writes itself]
  end
  classDef g fill:#c8e6c9,stroke:#2e7d32,color:#000
  classDef y fill:#fff9c4,stroke:#f9a825,color:#000
  classDef r fill:#ffcdd2,stroke:#c62828,color:#000
  class A1,A2,A3 g
  class B1,B2 y
  class C1,C2,C3,C4,C5,C6 r
```

Green attacks are stopped when the guard is on and applies. Yellow attacks are reduced, and a determined attacker can get around the guard. Red attacks are outside what UnInvited does.

## Legend

| Color | Meaning | Items |
|---|---|---|
| Green | Stopped when configured | Taint rule (needs a `taint` section), tag-character smuggling (always on), `npx` pin or `identityDir` (pinned local servers only) |
| Yellow | Partly stopped | Secret blocker (careless leaks), image links in results (the model's own links are red) |
| Red | Not covered | Shell, npm install scripts, direct file reads, lying output, harm inside allowed calls, links the model writes itself |

## Honest notes

- **Taint must be configured.** With no `taint` section the gateway applies no taint decision. Tools need labels, by `sources` and `sinks` or by a preset. Unlabeled tools are ignored unless `unlabeled` is `sink`, and that setting only covers risky servers (`http`, or stdio with no pin). The rule does not see reads the agent makes outside MCP. `serve --http` shares one taint state across all its clients.
- **The secret blocker catches careless leaks only.** It finds credential-shaped strings such as PEM keys, AWS key ids, GitHub tokens, `sk-` keys, Slack tokens, and `.env` blocks. Base64 encoding, splitting a value across fields, and other encodings get past it. It can also flag harmless text, and `allowTools` exempts a tool.
- **Links the model writes itself are not covered.** The link guard rewrites links that arrive in tool results. It does not touch the model's own output. In the default `images` mode it does not stop path or subdomain exfiltration such as `evil.com/<data>.png`. The `images-and-queries` mode strips query strings, but it does not stop that either, and it can break presigned URLs and OAuth links.
- **Code pinning has gaps.** `identityDir` skips `node_modules` and rejects more than 2000 files, so a compromised dependency is not caught. Pinning an exact package version is the main protection against an auto-updated malicious version.
- **UnInvited still does not judge prompts or model output.** See [Non-goals and limitations](limits.md) and the [overview](overview.md).
