# Devpost draft

Draft text for the Kiroween 2026 Devpost form (Frankenstein category, Best Student Project: Frankenstein). Every project fact comes from the repo: `README.md`, `docs/attack-results.md`, `docs/kiro-writeup.md`, `.kiro/steering/product.md`, and `git log`. Personal experience, motivation, and student details are not in the repo, so they are marked `TODO(author):`. Fill or delete each marker before submitting. Nothing here has been submitted.

## Project name

UnInvited

## Tagline

An MCP security gateway that blocks a tool call if the tool changed since you approved it, or if the caller's invitation doesn't cover the call.

## Inspiration

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. UnInvited applies that rule to AI agents that call tools over MCP, the Model Context Protocol.

TODO(author): in your own words, what made you build this and what worried you about agents calling tools. Do not copy it from anywhere else.

## What it does

UnInvited sits between an agent and its MCP tool servers and runs two checks on every `tools/call`. Both must pass; anything else is denied by default.

1. **Tool identity.** The gateway fingerprints each tool definition (RFC 8785 canonical JSON, SHA-256) and records the approved fingerprint and server identity in `uninvited.lock`. If a tool changed after approval, the call is blocked and the dashboard shows "Not who you invited".
2. **Authority.** The caller needs an invitation, which is a Biscuit capability token. Agents can narrow an invitation (tools, path prefix, expiry, argument values, a UTC time window, a call budget) but never widen it. Narrowing is offline, and an agent can also do it in-band by calling the gateway's `uninvited__narrow` tool. Revoking a token denies every token narrowed from it.

Around those checks:

- A risk scan at approval time flags invisible characters, instruction-like phrases, secret references, very long text, and encoded blobs in a tool's name, description, and schema. `approve` refuses a high-severity finding unless `--accept-risk` is given.
- An attack suite runs 49 named cases against the real gateway code with no network: 42 blocked, 2 allowed controls, and 5 documented expected misses (an allowed read that leaks data downstream, a shell command that bypasses the write hook, a tool approved after a person accepted a scanner finding, a base64-encoded secret, a link the model writes itself). All 49 match their declared result. The table is in `docs/attack-results.md`.
- Response guards for calls that pass both checks. A taint rule holds or denies a sink call after a source call, but only for tools you configure. A secret guard blocks careless leaks of common key formats, not encoded ones. Hidden Unicode tag text and image links are stripped from results, and links the model writes itself are not covered.
- A human approval gate, signed change-watch webhooks, `diff --ci` with a GitHub Action, a local console (`uninvited ui`), an opt-in hosted mode, and per-task Kiro invitations.

The live site at https://uninvited.onrender.com is a scripted replay of five scenarios. The agents there are scripted; the gateway, invitations, and demo servers are real code. The free instance may take a minute to wake.

## How we built it

The project was built solo with Kiro. It has 17 specs in `.kiro/specs/`, 16 of them design-first (design, then requirements, then tasks) and one fast-task (`container-runtime-fix`). Four steering files in `.kiro/steering/` hold the product terms, the stack and decision records, 26 security invariants, and test conventions. A `PreTaskExec` hook asks for one journal entry per spec task, and `docs/kiro-journal/` holds them. Six hooks are in `.kiro/hooks/`; three are enabled and three (the write guard and the per-task invitation hooks) ship disabled. A Kiro Power in `power/` carries the gateway entry and a setup skill. Property-based tests with fast-check check that a narrowed invitation never allows more than its parent, that fingerprints change when security-relevant fields change, and that nothing is forwarded unless both checks pass.

See `docs/kiro-writeup.md` for the per-spec table, the bugs with their commits, and what is not verified.

TODO(author): say in your own words how you worked with Kiro (what you reviewed, when you overrode it). The repo records one override, on call budgets.

## Challenges we ran into

Facts the repo records:

- Biscuit prints a line to stdout when it loads, which would corrupt a stdio MCP stream. A loader in the authority package redirects it (decision record DR-3).
- A first Render deploy crashed with a missing package because the Docker run stage had no dependencies. CI now starts the image and polls `/healthz`.
- Property tests found real bugs in hosted mode and webhooks: SQLite truncating text at a NUL byte so two workspace ids collided, base64url envelopes that could be re-encoded, and uppercase hex accepted in webhook signatures. A held call also hung when a hosted gateway was rebuilt. Commits are listed in `docs/kiro-writeup.md`.
- The `main` history was squashed on 2026-11-27 from 111 commits into 10, at the author's request, so intermediate commits do not each build. The originals are on the branch `backup/pre-squash`.

TODO(author): add the challenges that were hardest for you personally, if any.

## Accomplishments that we're proud of

- The claim that a narrowed invitation never allows more than its parent is checked by fast-check properties, not only by examples.
- The attack suite publishes its misses next to its blocks.
- The invitation is bound to approved tool fingerprints, so a call must pass both checks.

TODO(author): add what you are proud of, in your own words.

## What we learned

TODO(author): write what you learned. The repo does not record it, and this section should come from your experience.

## What's next

From the project's own limits and non-goals (`docs/limits.md`, `docs/non-goals.md`):

- Information-flow control, so an allowed read cannot leak through the agent. Today it can, and the attack table lists it as a miss.
- Proxying more than tool traffic (resources, prompts, sampling). Today only `tools/list`, `tools/call`, and `notifications/tools/list_changed` pass.
- A private-address blocklist for local remote upstreams. Hosted mode already has an SSRF-safe policy.
- Accounts and recovery for hosted mode, which has none.

TODO(author): say which of these you plan to pursue after the hackathon, if any.

## Built with

TypeScript 7, Node 24, pnpm, Biscuit (`@biscuit-auth/biscuit-wasm`), the MCP SDK v2 (`@modelcontextprotocol/server` and `client`), zod, React 19, Vite, `node:sqlite`, AES-256-GCM, RFC 8785 canonical JSON, Vitest, fast-check, Docker, Render, GitHub Actions, Kiro (specs, steering, hooks, Power).

## Try it

- Live site: https://uninvited.onrender.com
- Repository: TODO(author): add the public repository link (MIT license, `.kiro/` committed).
- Locally: `node scripts/setup.mjs`, then `pnpm attack-suite`. See `README.md`.

## Video

TODO(author): add the YouTube link (under 3 minutes). The script is `docs/video-script.md`.

## Student details

TODO(author): school and program.
TODO(author): expected graduation date.
TODO(author): student email or ID, if the form asks for proof of enrollment.
TODO(author): team members (the repo records one author) and their roles.
TODO(author): country or region of residence, if the form asks.
