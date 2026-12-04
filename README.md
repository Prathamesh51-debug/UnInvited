# UnInvited

> [!TIP]
> **Invite the agent in. Give it just enough access to do the job.**

UnInvited checks whether an AI agent's MCP tool call matches the approved tool and stays within the access you granted.

[![Website](https://img.shields.io/badge/Website-1F6B35?style=for-the-badge)](https://uninvited.onrender.com/)
[![Setup Guide](https://img.shields.io/badge/Setup%20Guide-945C0B?style=flat-square)](https://uninvited.onrender.com/setup-guide.html)
[![Documentation](https://img.shields.io/badge/Documentation-483D8B?style=flat-square)](docs/how-uninvited-works.md)

[![Built with Kiro](https://img.shields.io/badge/Built%20with-Kiro-6842A6?style=flat-square)](https://kiro.dev/)
![MCP](https://img.shields.io/badge/MCP-3C3C4A?style=flat-square)
![Biscuit](https://img.shields.io/badge/Biscuit-875017?style=flat-square)

[Jump to demo](#one-invitation-two-requests) · [How it works](docs/how-uninvited-works.md#how-it-works) · [Try it](#try-it)

## One invitation, two requests

I asked Kiro to diagnose a failed checkout build and granted it a read of the checkout log. I then requested the private payments log using the same MCP tool and invitation.

### 🟢 Allowed · Checkout log retrieved

Kiro successfully retrieved the log that explains why the checkout build failed. “Build failed” is the text returned from the log.

![Kiro successfully reads the checkout log, which records a failed build](docs/assets/kiro-checkout-allowed.png)

### 🔴 Denied · Private payments log blocked

UnInvited returned `authority_denied`. The private file stayed on the server.

![Kiro shows UnInvited denying the private payments read with authority_denied](docs/assets/kiro-payments-denied.png)

## Try it

- **[Try in your browser](https://uninvited.onrender.com/)**. Choose **Legitimate Delegation** for an allowed call or **Escalation Attempt** for a blocked one. Open the event log to see why. No sign-in is needed.
- **[Connect your agent](https://uninvited.onrender.com/setup-guide.html)**. Create a workspace, connect the demo server or your own MCP server, and issue an invitation. Hosted workspaces are temporary and can be lost when the service restarts or redeploys.

[![UnInvited homepage showing the browser scenario launcher](docs/assets/homepage.png)](https://uninvited.onrender.com/)

<details>
<summary>See the Setup Guide preview</summary>

![UnInvited Setup Guide showing the built-in demo and custom MCP server options](docs/assets/setup-guide.png)

</details>

## Run locally

Use Node.js 24.11.1 or later. From the repo root:

```sh
node scripts/setup.mjs
```

The setup script installs and builds the project, prepares the demo servers, and prints the gateway and Kiro MCP configuration. Run `pnpm run test` to check the project locally.

## Built with Kiro

UnInvited was built for **Kiroween 2026** in the **Frankenstein** category. The demo uses Kiro IDE as the MCP client.

[Kiro Specs](.kiro/specs/) · [Steering](.kiro/steering/) · [Hooks](.kiro/hooks/) · [UnInvited Power](power/)

**Stack** · TypeScript · Node.js · React · Vite · SQLite · Vitest · Docker · Render

[MIT License](LICENSE)
