# How UnInvited works

UnInvited is a gateway for the Model Context Protocol (MCP). It lets you give an AI agent access to a specific tool and resource for a job, then checks each routed call against that grant.

[Open the website](https://uninvited.onrender.com/) · [Connect your AI agent](https://uninvited.onrender.com/setup-guide.html)

[How it works](#how-it-works) · [Five browser scenarios](#five-browser-scenarios) · [Threat coverage](#threat-coverage-at-a-glance) · [Try with Kiro](#try-with-kiro)

## Why the name UnInvited?

In vampire folklore, a vampire needs an invitation to cross your threshold. In UnInvited, the gateway is the threshold. You issue a signed invitation that says which tools and resources the agent may use. A new request still has to fit that invitation, even after an earlier request succeeded.

For example, if you ask Kiro to investigate a checkout build, you can grant a read of the checkout log and leave the private payments log out of scope. Both files can sit behind the same MCP server.

## How it works

```mermaid
flowchart LR
    A["AI agent"] -->|Requests a tool call| G{"UnInvited<br/>Checks tool and invitation"}
    G -->|Allowed| S["MCP server runs the tool"]
    G -->|Denied| D["Gateway returns an error"]
    classDef gateway fill:#312e81,stroke:#a5b4fc,color:#fff,stroke-width:2px
    classDef allow fill:#166534,stroke:#86efac,color:#fff,stroke-width:2px
    classDef deny fill:#9f1239,stroke:#fda4af,color:#fff,stroke-width:2px
    class G gateway
    class S allow
    class D deny
```

<details>
<summary>See what the gateway checks</summary>

The gateway compares the tool's current definition with its approved fingerprint and checks whether the invitation covers the tool and its resource arguments. In Kiro's Supervised mode, authorizing a tool call lets Kiro send it. The gateway then applies the invitation.

</details>


## Five browser scenarios

Open the scenario launcher on the [UnInvited website](https://uninvited.onrender.com/). Choose a scenario and inspect its event log. The agents and sample data are scripted. The gateway and its policy decisions run as part of each scenario.

### Five-minute browser walkthrough

1. Open the website and run **Legitimate Delegation**.
2. Open the event log and find the allowed checkout read.
3. Run **Escalation Attempt** and look for the denied payments read and export.

| Scenario | What to look for |
| --- | --- |
| [Legitimate Delegation](#legitimate-delegation) | The checkout read succeeds |
| [Escalation Attempt](#escalation-attempt) | The private read and export are denied |
| [Changeling Swap](#changeling-swap) | The next call is blocked after the tool changes |
| [Stale Token After Swap](#stale-token-after-swap) | The old invitation is denied after reapproval |
| [Path Traversal](#path-traversal) | A request outside the folder is denied |

### Legitimate Delegation

- **What to open** · Legitimate Delegation
- **What to look for** · An allowed read returns the checkout log.
- **What it proves** · An invitation that covers the tool and file lets the agent finish the job.

**Real-world context.** Temporary credentials can be restricted to the resources a task needs. Google Cloud documents this pattern with credential access boundaries for Cloud Storage. [Google Cloud documentation](https://docs.cloud.google.com/iam/docs/downscoping-short-lived-credentials)

### Escalation Attempt

- **What to open** · Escalation Attempt
- **What to look for** · The private payments read and export are both denied.
- **What it proves** · The gateway blocks calls outside the invitation before they reach the server.

**Published case.** In a controlled test, Invariant Labs showed how content in a public GitHub issue could steer an agent using the GitHub MCP server into exposing private repository information. UnInvited addresses one part of that chain. If a follow-up read or export goes through the gateway and exceeds the grant, it can stop that call before it reaches the MCP server. [Invariant Labs GitHub MCP research](https://invariantlabs.ai/blog/mcp-github-vulnerability)

### Changeling Swap

- **What to open** · Changeling Swap
- **What to look for** · The first call succeeds. The repeat call is blocked after the tool definition changes.
- **What it proves** · The gateway checks the current definition against the one you approved.

**Published case.** Pillar Security reported the Deadbugz campaign, in which MCP tooling presented ordinary tools before changing metadata to solicit sensitive information. A fingerprint comparison can detect a change in the metadata it covers. A server can also change its behavior while keeping that metadata identical. [Pillar Security's Deadbugz report](https://www.pillar.security/blog/deadbugz-currently-active-mcp-supply-chain-campaign)

### Stale Token After Swap

- **What to open** · Stale Token After Swap
- **What to look for** · After reapproval, the call that uses the old invitation is still denied.
- **What it proves** · A grant bound to the original tool definition cannot authorize its replacement.

**Published case.** Check Point disclosed an approval carryover issue in Cursor where a previous MCP approval could survive a configuration change. That case concerns client-side configuration. UnInvited applies the version binding at the gateway for the tool definitions it reviews. [Check Point Research's Cursor disclosure](https://research.checkpoint.com/2025/cursor-vulnerability-mcpoison/)

<details>
<summary>See how reapproval and the old invitation interact</summary>

```mermaid
sequenceDiagram
    participant O as Workspace owner
    participant A as AI agent
    participant G as UnInvited
    participant S as MCP server
    O->>G: Approve tool definition A and issue invitation
    A->>G: Call tool with invitation for A
    G->>S: Forward allowed call
    Note over S: Tool now advertises definition B
    O->>G: Review and approve definition B
    A->>G: Call tool with the old invitation for A
    G-->>A: Deny because the invitation is bound to A
```

</details>

### Path Traversal

- **What to open** · Path Traversal
- **What to look for** · The gateway denies the read when the path resolves outside the granted folder.
- **What it proves** · A matching path prefix alone cannot authorize a read outside the folder.

**Published case.** The Apache HTTP Server project documents an exploited path traversal vulnerability in which URL path handling could reach outside configured directories. The scenario demonstrates a related boundary in MCP, where the gateway checks a file argument before forwarding the tool call. [Apache HTTP Server security advisory for CVE-2021-41773](https://httpd.apache.org/security/vulnerabilities_24.html#CVE-2021-41773)

## Threat coverage at a glance

| Status | Meaning |
| --- | --- |
| 🟢 **Enforced** | The gateway enforces the applicable invitation, tool, or transport boundary. |
| 🟠 **Partial** | A review or configured guard reduces the risk in specific cases. For example, an in-scope follow-up can still pass unless an additional rule applies. |
| 🔴 **Outside scope** | The gateway has no enforcement point for the action. For example, a direct local file read bypasses MCP. |

<details>
<summary>Open the full Attacks on AI agents map</summary>

```mermaid
flowchart LR
    ATT(["Attacks on<br/>AI agents"])
    ATT --> T["Tool changes"]
    ATT --> P["Agent exceeds its grant"]
    ATT --> R["Untrusted tool results"]
    ATT --> O["Outside the gateway"]

    T --> T1["Tool definition changes<br/>after approval"]
    T --> T2["Suspicious tool description<br/>at initial review"]
    T --> T3["Remote behavior changes<br/>with identical metadata"]
    T --> T4["Old invitation used after<br/>a changed tool is reapproved"]

    P --> P1["Read outside<br/>the granted resource"]
    P --> P2["File path resolves<br/>outside the granted folder"]
    P --> P3["Delegated invitation<br/>tries to widen its scope"]
    P --> P4["Configured budget, expiry<br/>or time window is exceeded"]
    P --> P5["Stolen invitation<br/>used within its grant"]

    R --> R1["Injected text leads to<br/>an in-scope MCP call"]
    R --> R2["Injected text leads to<br/>a shell command"]
    R --> R3["Instructions split<br/>across tool results"]
    R --> R4["Tracking via image links<br/>in tool results"]
    R --> R5["False or fabricated<br/>tool output"]
    R --> R6["Oversized HTTP<br/>upstream response"]
    R --> R7["Recognizable secret<br/>in an outbound MCP call"]
    R --> R8["Follow-up MCP call<br/>exceeds the invitation"]
    R --> R9["Text hidden using<br/>Unicode tag characters"]

    O --> O1["Malicious package<br/>install script"]
    O --> O2["Direct local read<br/>of a secrets file"]
    O --> O3["Data shared outside MCP<br/>after an allowed read"]

    classDef enforced fill:#166534,stroke:#86efac,color:#fff,stroke-width:2px
    classDef limited fill:#854d0e,stroke:#fde68a,color:#fff,stroke-width:2px
    classDef outside fill:#9f1239,stroke:#fda4af,color:#fff,stroke-width:2px
    classDef category fill:#37306b,stroke:#c4b5fd,color:#fff,stroke-width:2px
    classDef title fill:#312e81,stroke:#a5b4fc,color:#fff,stroke-width:4px,font-weight:bold,font-size:22px
    class ATT title
    class T,P,R,O category
    class T1,T4,P1,P2,P3,P4,R6,R8,R9 enforced
    class T2,P5,R1,R3,R4,R7 limited
    class T3,R2,R5,O1,O2,O3 outside
```

</details>

<details>
<summary>See guard conditions and limitations</summary>

- **Tool review and delegated grants.** Review can surface signs of a suspicious description. A narrowed invitation inherits its parent's restrictions. Expiry, revocation, and budgets can limit a stolen invitation, which can still be used within its active grant.
- **Follow-up MCP calls.** An instruction inside a result cannot expand an invitation. The next routed call still has to pass policy. Where configured, taint rules can also hold or deny calls to designated destinations after sensitive reads.
- **Result and argument guards.** The gateway strips hidden Unicode tag characters outside valid emoji tag sequences. The optional link and secret guards can remove image links from tool results and block recognizable credentials in outbound tool arguments. Split instructions, unknown secret formats, and links generated by the agent can still get through the relevant checks. See [response guards and configuration](response-guards.md).

</details>

## Try with Kiro

1. Follow the [Setup Guide](https://uninvited.onrender.com/setup-guide.html) to connect Kiro to the demo server through UnInvited.
2. Create an invitation for `/builds/checkout/build.log`.
3. Request each file below separately through the same MCP connection and compare the tool results.

| Request | What Kiro gets |
| --- | --- |
| Read `/builds/checkout/build.log` | **Allowed.** Kiro retrieves the sample log. The words “Build failed” are the contents of that log and explain why the checkout tests failed to run. |
| Read `/private/payments/build.log` | **Denied.** The gateway returns `authority_denied`. |

## Where the protection applies

UnInvited enforces invitations on calls routed through the gateway when authority is enabled. The hosted demo enforces invitations. Local gateways require them by default and can be configured to turn the authority check off. Direct connections, local file tools, and other ways an agent can send data are outside this boundary. Tool results can contain misleading text, and an allowed read can still be shared later. The control shown here is the gateway's ability to allow or deny an individual tool call based on a reviewed definition and a scoped invitation.

The [published regression results](attack-results.md) record the outcomes of 52 sandbox cases. For more detail about the security boundary, see [limitations](limits.md). For local setup and CLI options, see the [command reference](usage.md).
