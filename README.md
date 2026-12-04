# UnInvited

> [!TIP]
> **Invite the agent in. Give it just enough access to do the job.**

UnInvited is a Model Context Protocol (MCP) gateway that gives AI agents access to the tools and resources you approve for a task.

[![Website](https://img.shields.io/badge/Website-1F6B35?style=flat-square)](https://uninvited.onrender.com/)
[![Setup Guide](https://img.shields.io/badge/Setup%20Guide-945C0B?style=flat-square)](https://uninvited.onrender.com/setup-guide.html)
[![Documentation](https://img.shields.io/badge/Documentation-483D8B?style=flat-square)](docs/how-uninvited-works.md)

[![Built with Kiro](https://img.shields.io/badge/Built%20with-Kiro-6842A6?style=flat-square)](https://kiro.dev/)
![MCP](https://img.shields.io/badge/MCP-3C3C4A?style=flat-square)
![Biscuit](https://img.shields.io/badge/Biscuit-875017?style=flat-square)

[Jump to demo](#one-invitation-two-requests) · [How it works](#how-it-works) · [Try it](#try-it)

## How it works

You issue a signed Biscuit invitation for the task. By default, UnInvited checks the invitation and the tool definition before forwarding each call.

```mermaid
flowchart LR
    A["AI agent"] --> G{"UnInvited"}
    G -->|Allowed| S["MCP server"]
    G -->|Denied| D["Blocked at gateway"]
    classDef gateway fill:#312e81,stroke:#a5b4fc,color:#fff,stroke-width:2px
    classDef allowed fill:#166534,stroke:#86efac,color:#fff,stroke-width:2px
    classDef denied fill:#9f1239,stroke:#fda4af,color:#fff,stroke-width:2px
    class G gateway
    class S allowed
    class D denied
```

The gateway covers calls sent through it. Direct access to local files or the shell falls outside this boundary. [See the full threat coverage map](docs/how-uninvited-works.md#threat-coverage-at-a-glance).

## One invitation, two requests

I gave Kiro an invitation to read one sample checkout log. Then I requested two files through the same MCP tool and invitation.

### 🟢 Allowed · Checkout log retrieved

Kiro successfully read `/builds/checkout/build.log`. The sample log says the checkout tests could not load their configuration.

![Kiro successfully reads the checkout log, which records a failed build](docs/assets/kiro-checkout-allowed.png)

### 🔴 Denied · Private payments log blocked

UnInvited rejected the request for `/private/payments/build.log` before it reached the file server. Kiro received `authority_denied`.

![Kiro shows UnInvited denying the private payments read with authority_denied](docs/assets/kiro-payments-denied.png)

## Try it

- **[Try in your browser](https://uninvited.onrender.com/watch)**. Choose **Legitimate Delegation** for an allowed call or **Escalation Attempt** for a blocked one. Open the event log to see why. No sign-in is needed.
- **[Connect your agent](https://uninvited.onrender.com/setup-guide.html)**. Create a workspace, connect the demo server or your own MCP server, and issue an invitation. Hosted workspaces are temporary and can be lost when the service restarts or redeploys.

[![UnInvited homepage showing the browser scenario launcher](docs/assets/homepage.png)](https://uninvited.onrender.com/)

<details>
<summary>See the Setup Guide preview</summary>

![UnInvited Setup Guide showing the built-in demo and custom MCP server options](docs/assets/setup-guide.png)

</details>

## Run locally

Have Node.js 24.11.1 or later and pnpm 10.34.9 on your PATH. Run this from the repository root.

```sh
node scripts/setup.mjs
```

The setup script installs dependencies, builds the project, and prepares an invitation. Copy the printed MCP entry into your Kiro workspace configuration. The script saves the invitation to a local file that the entry references. Run `pnpm run test` to check the project locally.

## Built with Kiro

UnInvited was built for **Kiroween 2026** in the **Frankenstein** category. The demo uses Kiro IDE as the MCP client.

[Kiro Specs](.kiro/specs/) · [Steering](.kiro/steering/) · [Hooks](.kiro/hooks/) · [UnInvited Power](power/)

**Stack** · TypeScript · Node.js · React · Vite · SQLite · Vitest · Docker · Render

[MIT License](LICENSE)
