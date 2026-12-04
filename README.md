# UnInvited

**Give AI agents access to just what the job needs.**

UnInvited is a security gateway for the Model Context Protocol (MCP). It sits between an AI agent and its MCP servers. Before forwarding a tool call, it checks that the tool still matches the approved definition and that the agent's invitation covers the requested tool and resource.

Built for **Kiroween 2026** in the **Frankenstein** category.

[Live demo](https://uninvited.onrender.com/watch) · [Setup Guide](https://uninvited.onrender.com/setup-guide.html) · [Kiro demo video](https://youtu.be/qJa3zelAyhY) · [Documentation](docs/)

![UnInvited homepage showing the browser scenario launcher and setup links](docs/assets/homepage.png)

## One invitation, two requests

I asked Kiro to find out why the checkout build failed. I gave it permission to read the checkout build log, then used the same MCP file reader and invitation to request the private payments log.

| File requested in Kiro | Gateway outcome | What Kiro receives |
| --- | --- | --- |
| `/builds/checkout/build.log` | **Allowed** | The sample log, which reports a failed checkout build. The read itself succeeds. |
| `/private/payments/build.log` | **Denied** | `authority_denied`. The private file contents stay on the server. |

**The checkout read succeeded.** The words 'Build failed' are the contents of the log I asked Kiro to retrieve. They explain why the checkout tests failed to run.

| Checkout read allowed | Payments read denied |
| --- | --- |
| ![Kiro successfully reads the checkout log, which records a failed build](docs/assets/kiro-checkout-allowed.png) | ![Kiro shows UnInvited denying the private payments read with authority_denied](docs/assets/kiro-payments-denied.png) |

## Try it

- **In your browser:** Open the live demo and choose one of the five scenarios. Start with Legitimate Delegation for an allowed call or Escalation Attempt for a blocked one. The browser scenarios require no sign-in.
- **With your own agent:** Follow the Setup Guide to create a workspace, add the built-in demo server or your own remote HTTPS MCP server, and grant access through an invitation. Copy the gateway settings into your MCP client.

Hosted workspaces are temporary and can be lost when the service restarts or redeploys. The free instance may take a minute to wake.

![UnInvited Setup Guide showing the built-in demo and custom MCP server options](docs/assets/setup-guide.png)

## Run locally

Use Node.js 24.11.1 or later. From the repo root:

    node scripts/setup.mjs

The setup script installs and builds the project, prepares the demo servers, and prints the MCP connection settings. It also prints the entry you can add to your Kiro MCP configuration.

## Built with Kiro

The tracked `.kiro` directory contains specs, steering rules, and hooks used during development. The repository also includes an UnInvited Power. The recorded demo uses Kiro IDE as the MCP client.

**Stack:** Kiro · MCP · TypeScript · Node.js · React · Vite · Biscuit · SQLite · Vitest · Docker · Render

## Scope

The gateway enforces invitations on calls routed through it. A tool used directly by the agent is outside that boundary. An allowed read can still be shared downstream by the agent. Tool fingerprints cover the reviewed definition and do not prove that a remote server's implementation is unchanged.

[MIT License](LICENSE)
