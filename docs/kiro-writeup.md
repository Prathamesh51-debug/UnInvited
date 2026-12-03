# How UnInvited was built with Kiro

Draft for the Kiroween 2026 submission form. Every fact below comes from the repo: `.kiro/specs/`, `.kiro/steering/`, `.kiro/hooks/`, `power/`, `docs/kiro-journal/` (one file per spec task), `git log`, and DR-0 to DR-4 in `.kiro/steering/tech.md`. Journal citations are file names in `docs/kiro-journal/`. Commit citations are short hashes. Parts that need the author's own experience are marked `TODO(author):`.

## Overview

UnInvited is an MCP security gateway. It denies a tool call if the tool changed since you approved it, or if the caller's invitation (a Biscuit capability token that can only be narrowed) does not cover the call.

The project has 17 specs. Sixteen use the design-first workflow (Design, then Requirements, then Tasks); `container-runtime-fix` uses the fast-task workflow (`.config.kiro` in each spec directory). Each spec task has a journal entry written by a `PreTaskExec` hook (see Hooks).

TODO(author): one or two sentences on why you chose Kiro and design-first for a security project. Do not copy this from anywhere else.

## Specs

| Spec | What it built | Where to look |
|---|---|---|
| `project-foundation` | pnpm workspace pinned to pnpm 10.34.9, `@uninvited/core` with the default-deny verdict combiner, CI, four steering files, two hooks, the journal, time-boxed spikes for Biscuit and the MCP SDK v2, decision records DR-0 to DR-4. | `6c5d47e` to `40803a4`; `2026-11-17-project-foundation-8.2.md`, `-8.6.md` |
| `tool-identity` | Check 1: RFC 8785 fingerprint of a tool definition (SHA-256), field-level diff, server identity for local, `npx`, and remote servers, `uninvited fingerprint`, and the `crypt-files` and `mailer-export` demo servers with changeling modes. | `64492b3`, `045e6fc`, `c46ae20`, `a35a79d`, `b9952e2`; `2026-11-17-tool-identity-3.2.md` |
| `gateway-pinning` | The stdio gateway: config, `uninvited.lock`, pin evaluation, audit log, proxy of `tools/list` and `tools/call` only, `list_changed` blocking, `approve`, `diff`, `status`, and the SessionStart routing check. | `e1fb7f4`, `e41f972`, `9986491`; `2026-11-17-gateway-pinning-3.3.md` |
| `authority` | Check 2: Biscuit invitations that can only be narrowed, resource-path normalization, session binding, owner-only root key store, a loader that keeps Biscuit's stdout line out of the protocol stream, `invite`, `narrow`, `check`. | `ddf407f`, `9d60370`, `836a39f`, `adc0a60`, `60c6d65`, `16bc853`; `2026-11-18-authority-4.2.md` |
| `scenarios-dashboard` | Three scripted agents, five scenarios, a sandboxed `node:http` server with SSE, the first dashboard page, the Dockerfile. | `cc91a4d`, `19544ee`, `5025c28`, `aaa09e5`; `2026-11-20-scenarios-dashboard-2.3.md` |
| `dashboard-visuals` | Two rounds of mockups (14 directions, then 15 variations), then the chosen corkboard theme, delegation graph, token inspector, "Not who you invited" diff view, axe and keyboard tests, a CSP build check. | `d7bfd24`, `ddc72a5`, `0f25f57`, `d94e693`, `e32d8c8`, `e50c659`; `2026-11-21-dashboard-visuals-3.2.md` |
| `container-runtime-fix` | Fix for the first Render deploy crash, a CI step that starts the image and polls `/healthz`, Render settings in `docs/deploy.md`. | `fba3ed8`, `93c6422`, `9be2357`; `2026-11-21-container-runtime-fix-2.1.md` |
| `kiro-integration` | The write-guard hook (ships disabled), the Kiro Power, `uninvited init`, the demo flow and manual checklist in `docs/kiro-demo.md`. | `cb58465`, `d8a2085`, `e2d4835`, `0c2ee96`, `0d6422c`; `2026-11-22-kiro-integration-4.1.md` |
| `hardening` | History-wide secret scanner in CI, a smoke test of the live URL every 30 minutes, dependency audit, GitHub Actions pinned to commit SHAs, README limitations. | `20c5618`, `f5711d0`, `27aec7c`, `f74e9f4`, `c97fe5f`; `2026-11-17-hardening-2.3.md`, `2026-11-22-hardening-4.1.md` |
| `engine-remote-rules` | Remote `http` upstreams with an upstream policy, `serve --http`, an authenticated `/events` stream, argument, time-window, and budget narrowing rules, usage and revocation stores, `uninvited revoke`. | `9efe265`, `6f1ad52`, `b982162`, `81f5d35`, `5d4fe27`, `f4a9982`; `2026-11-25-engine-remote-rules-8.4.md` |
| `local-console` | `uninvited ui`: a loopback console for servers, tool approvals and resource mappings, invitations, live events, and usage, over a `ConsoleBackend` interface. | `8a266f7`, `bc18573`, `abfd39a`, `7c28d40`; `2026-12-01-local-console-2.8.md`, `2026-12-02-local-console-3.5.md` |
| `hosted-mode` | A hosted `ConsoleBackend` over a `node:sqlite`-backed `WorkspaceStore`, workspace isolation, AES-256-GCM encryption at rest, SSRF-safe hosted upstream policy with DNS pinning, an in-process demo upstream, and a per-workspace gateway at `POST /mcp/:id`. | `76b7ed0`; `2026-11-27-hosted-mode-1.1.md`, `2026-11-27-hosted-mode-4.2.md` |
| `submission-prep` | This write-up, the README intro, the pre-public audit, a fresh-clone check script, post drafts, a video script, and a document-limits test. | `6eb9fa3`, `5a92b47`, `32fe1d0`; `2026-11-26-submission-prep-1.1.md` |
| `change-watch` | Done. Signed outbound webhooks (generic, Slack, Discord) for local and hosted mode with a bounded retrying dispatcher and the hosted SSRF policy, `diff --ci` and a composite GitHub Action, and an operator-configured hosted `/tracker` page and RSS feed with capped history. Five property tests cover signing, payload privacy, SSRF-safe delivery, `diff --ci` exit codes, and tracker history. | `543d30f`, `641a71f`; `2026-11-27-change-watch-1.1.md`, `2026-11-27-change-watch-8.2.md` |
| `human-approval` | Done (all 34 tasks checked). Approval rules that hold a call after both checks allow it until a person decides in the console, with file-backed and in-memory stores, hosted wiring, and property tests. | `b1e3224`; `2026-11-27-human-approval-1.1.md`, `2026-12-03-human-approval-6.5.md` |
| `kiro-task-invitations` | Per-task write invitations: `task-scope`, `task-start`, `task-end` derive a write scope from `tasks.md` and mint a short-lived token, `check --spend` charges budgets, and the write guard enforces the token and protected paths. Hooks ship disabled. | `f12347a`; `2026-11-27-kiro-task-invitations-1.1.md`, `2026-12-03-kiro-task-invitations-5.2.md` |
| `judge-ready` | The seven slices that make the project easy to check: in-band narrowing through the reserved `uninvited__narrow` tool, a tool-description risk scanner that blocks approval of high-severity findings unless `--accept-risk` is given, an attack suite of 52 named cases against the real gateway (45 blocked, 2 allowed controls, 5 expected misses, table in `docs/attack-results.md`), a filesystem-shaped stdio fixture and `docs/real-upstream.md`, `scripts/setup.mjs`, console first-run checklist and quarantine stamp, and a one-screen README with the positioning rewrite in `product.md`. Six property tests cover narrowing, the scanner, and attack-suite determinism. See `.kiro/specs/judge-ready/`. | Not committed when this row was written, so no hashes; the spec is in `.kiro/specs/judge-ready/` and its journal is intentionally empty (the spec notes say no journal files). |
| `response-guards` | Guards for calls that pass both checks: a taint rule that holds or denies a sink call after a source call (needs configuring), a secret guard for careless leaks, hidden-text and image-link guards on results, default `identityDir` pinning, and an `npx` unpinned-version warning. Ten new attack cases. | `be8a239`, `ddcc388`, `ac16826`, `6ebd0bf`, `981542b` |
| `demo-fixes` | Verified a hardening pass and fixed the hosted demo panel, tool-name format, budget reason code, hosted keep-token text, and three response-guard bypasses. | Not committed when this row was written, so no hashes for the demo-fixes code; the hardening commits it verified are on `main`: `6999ff2`, `691d8ff`. |

TODO(author): add one sentence per spec on what you decided versus what Kiro proposed, if you want that in the form. The repo does not record it.

## Other bugs caught

Each item names where the repo records it. "Property" means a fast-check test.

1. **Render crash, `ERR_MODULE_NOT_FOUND`.** The first Render deploy crashed with `Cannot find package '@uninvited/scenarios'`, because the Docker run stage never installed dependencies and CI only built the image (`container-runtime-fix/requirements.md`, line 5). Commit `fba3ed8` added `RUN pnpm install --frozen-lockfile --prod --filter @uninvited/dashboard-server...` to the run stage. Task 2.1 checked it on a simulated layout because the Docker daemon was not running (`2026-11-21-container-runtime-fix-2.1.md`). Commit `93c6422` makes CI start the image and poll `/healthz`, so a build that cannot start now fails CI.
2. **Smoke script crashed on Windows.** The CLI tests for `scripts/smoke.mjs` showed that `process.exit()` with live fetch sockets ended Node with exit `0xC0000409`. The script now sets `process.exitCode` and lets Node drain the sockets (`2026-11-17-hardening-2.3.md`, test commit `f5acdc9`; see the comment in `scripts/smoke.mjs`).
3. **Console had no resource-mapping editor.** A tool without a `resources` entry is denied as `tool_unmapped` (invariant 1), and the only way to add the entry was to edit the config by hand. Task 2.8 added list, set, and remove for mappings, written atomically and validated with `parseConfig` (`2d19e1f`), and a per-tool select in the Tools view (`33c8101`). The local-backend integration test no longer edits the config by hand (`2026-12-01-local-console-2.8.md`).
4. **Denial text said "(ok)".** The gateway's text for a denied call printed "(ok)" instead of the reason. Fixed in `9d6413c`, noted in `2026-11-20-scenarios-dashboard-2.3.md`.
5. **Fingerprint values leaked into the dashboard trace.** Found in task 3.1 and removed in `e995e09`; the hygiene check now rejects `sha256:` in every scenario's trace JSON (`2026-11-21-dashboard-visuals-3.2.md`).
6. **Wrong denial reason for an unconnected server.** New proxy tests showed that an identity mismatch or corrupt lock was reported as `upstream_unavailable`. `proxy.ts` now reports `identity_mismatch` or `lock_invalid` (`2026-11-17-gateway-pinning-3.3.md`).
7. **Paging bug in the console audit history.** An example test showed that when `limit` cut the window, `nextCursor` skipped unread older lines. It now returns the exact byte offset of the oldest unread line (`2026-11-26-local-console-2.4.md`).
8. **Hygiene test caught a stdout write.** The existing hygiene test flagged a `process.stdout` use in `serve.ts`; the writer is now injected from the bin (`2026-11-25-engine-remote-rules-8.3.md`, commit `fae77a1`).
9. **Wrong schema URLs in the Power.** The URLs for `plugin.json` and `mcp.json` were guessed (`kiro.dev/schemas`). The docs list `agent-plugins.org/schemas/1.0.0/*`, and commit `dba50b0` replaced them (`2026-11-22-kiro-integration-4.1.md`).

### What the property tests found

The product bugs that property tests found are in "Bugs the specs and properties caught" below (items 3, 4, and 5). The `PBT catches` lines also record these test-side or harness findings:

- Transport parity (`2026-11-25-engine-remote-rules-8.4.md`): the SDK client's implicit `tools/list` before `callTool` added gateway traffic on the in-memory side, and both sides shared one lock file that the gateway rewrites, so the first change was recorded as `tool_changed` and later ones as `tool_quarantined`. The harness now sends raw requests and gives each side its own lock copy.
- Console no-session property (`2026-11-26-local-console-3.4.md`): counterexample `["GET",{"path":"//api"},"Bearer ","[]"]`. Paths that do not start with `/api` are static (404), not 401. The test expectation changed, not the property.
- Console Host and Origin property (`2026-12-02-local-console-3.5.md`): counterexamples were Origin `" http://127.0.0.1:P"` (HTTP strips header whitespace) and Host `""` (the Node client replaces it). The wire-level generators now exclude both; the pure-guard tests still cover them.
- Console invitations property (`2026-11-26-local-console-2.6.md`): a generator made sessions shorter than 8 characters, which give `session_invalid`. The generator changed.
- Lock annotations (`2026-11-17-gateway-pinning-2.2.md`): the generator produced `-0`, which JSON text cannot carry. It now round-trips through JSON.
- Several properties hit Vitest's 5 s default timeout at `FC_NUM_RUNS=200` or `1000` (file store, events, revocation, Biscuit calls). They got explicit timeouts; no counterexample was involved (`2026-11-25-engine-remote-rules-4.3.md`, `-5.1.md`, `-6.2.md`).

TODO(author): if you remember other property-test catches beyond the journal, add them here.

## Bugs the specs and properties caught

Each item was checked on 2026-12-03 against `git log main` and the named journal file before it was written. Per-fix commits were squashed, so each fix below is cited by the `main` commit that contains it. Where an item says "property", a fast-check test produced the counterexample.

1. **Call budgets bypassable with fresh child tokens (design flaw, closed before shipping).** The first design counted a budget only on the invitation's last block, so a holder could mint narrowed children and each child would start its own count. The author's security override replaced that with per-block counters, and commit `5d4fe27` charges every block that declares a budget, with rollback on denial (`2026-11-25-engine-remote-rules-7.1.md`, security invariant 14). No exploit was run against the earlier design; the attack case `budget-fresh-child-tokens` in `docs/attack-results.md` now checks the fixed behavior.
2. **Argument rules denied every call.** `authority-check.ts` never passed argument values to `authorize`, so a token with `--arg` or `--arg-suffix` read its constrained argument as missing and denied. Commit `44c7a02` passes top-level string arguments through (`2026-11-25-engine-remote-rules-9.2.md`, "Part A"). The journal records no property catch for this one.
3. **SQLite NUL truncation collided workspace ids (property).** The workspace-isolation property on the SQLite store shrank to ids `["a\u0000",""]`: `node:sqlite` truncates text at NUL, so `a\u0000` was stored and found as `a`, aliasing another workspace's id. Commit `76b7ed0` rejects NUL in store ids and strings (`2026-11-27-hosted-mode-2.3.md`).
4. **Malleable base64url envelopes (property).** The canonical-encoding property failed: changing the last character of a ciphertext to one that decodes to the same bytes was still accepted by `open()`. The envelope was malleable, not forgeable. Commit `76b7ed0` requires canonical decoding in `open()`, `parseWorkspaceKey`, and master key decoding (`2026-11-27-hosted-mode-2.5.md`).
5. **Uppercase-hex webhook signatures accepted (property).** The header-text property shrank to a signature header with one hex digit changed from `e` to `E`, which was still accepted because the pattern allowed `[0-9a-fA-F]`. One signature had several valid header texts. Commit `543d30f` accepts lowercase only (`2026-11-27-change-watch-1.5.md`).
6. **A held call hung when a hosted gateway was rebuilt.** Closing a gateway while a call waited for approval left the client with no reply. Commit `b1e3224` makes `Gateway.close()` close the approval gate and wait up to 2 s for in-flight calls to send their deny, so the client gets `approval_unavailable` (`2026-11-27-human-approval-5.3.md`). Closing the gateway also tears down the HTTP exchange, so the test checks the audit line instead of the client response. No property found it; the journal records it as a fix.

### History note

The history on `main` is not the original one. On 2026-11-27, at the author's request, 111 commits made after `b116cfc` were squashed into 10 commits (`6eb9fa3` through `c42dcab`), and 10 more were committed on top. `git rev-list --count b116cfc..backup/pre-squash` gives 111 and `git rev-list --count b116cfc..main` gives 20. The original commits are kept on the branch `backup/pre-squash`, which is also on the remote. The squashed commits do not each build or pass tests, because each one groups work from several tasks. Commits before `b116cfc` were not rewritten. The cited fix hashes above were checked with `git log --all`; `5d4fe27` and `44c7a02` are on both branches, the rest only on `backup/pre-squash`. This replaces the earlier statement in `docs/pre-public-audit.md` that nothing was rewritten, which was true on 2026-11-23, before the squash.
## Steering

Four files in `.kiro/steering/`, written on day 1 (`3c11f35`) and updated by later specs:

- `product.md`: the pitch, the two checks, the glossary, an honest-positioning section (what is common, related research, what UnInvited adds), the Frankenstein parts list, non-goals.
- `tech.md`: stack, exact package versions, import paths verified against installed typings, commands, Windows rules, CI rules, commit rules, and DR-0 to DR-4.
- `security-invariants.md`: 26 numbered rules, each with a one-line reason (default deny, path normalization, session binding, no secrets in logs, loopback binding, budgets on every block, console secrets, hosted isolation, approval, webhooks).
- `testing.md`: test conventions, loaded for `*.test.ts` files.

Journal entries cite steering in most tasks. For example, task 8.2 of `project-foundation` used invariant 10 (template parameters only) and the `.ts` import suffix rule for spikes (`2026-11-17-project-foundation-8.2.md`).

TODO(author): say which steering rule changed what Kiro produced, in your own words.

## Hooks

Six files in `.kiro/hooks/`:

| Hook | Trigger | Status | What it does |
|---|---|---|---|
| `kiro-journal` | `PreTaskExec` | enabled | Asks for one journal file per spec task. |
| `test-core-on-save` | `PostFileSave` on `packages/core/**/*.ts` | enabled | Runs `scripts/hooks/run-core-tests.mjs`. |
| `check-mcp-routing` | `SessionStart` | enabled | Warns about MCP servers in `.kiro/settings/mcp.json` that bypass the gateway. |
| `uninvited-write-guard` | `PreToolUse` on `write` | **disabled** | Blocks a `write` unless an invitation covers the path. It guards `write` only, never `shell` (invariant 9). |
| `uninvited-task-start` | `PreTaskExec` | **disabled** | Mints a per-task write invitation from `tasks.md`. |
| `uninvited-task-end` | `PostTaskExec` | **disabled** | Revokes that invitation. |

The write guard ships disabled, and `docs/kiro-demo.md` lists what is not verified, such as the IDE `write` tool's exact path field. All hook commands are `node <script>.mjs` because of the Windows rules in `tech.md`.

## Power

`power/` holds `plugin.json` (name `uninvited`, version 0.1.0, MIT), `mcp.json`, and `skills/uninvited-setup/SKILL.md`, which walks through build, `init`, `approve`, `invite`, and restarting the MCP server. It is imported from the Powers panel with Add Custom Power. Whether a hook can ship inside a Power is not documented, so it does not (`tech.md`). Details are in `docs/kiro-demo.md`.

TODO(author): record what happened when you imported the Power in Kiro. The checklist in `docs/kiro-demo.md` is still manual.

## Decision records

All five are in `tech.md`, each with dated evidence from `spikes/*/EVIDENCE.md`.

- **DR-0, pnpm pin.** Without `packageManager`, Corepack 0.34.2 chose pnpm 12.21.0 and failed with `MODULE_NOT_FOUND` for `bin/pnpm.cjs`. Pinned to pnpm 10.34.9, which still ships that file.
- **DR-1, Biscuit.** `pnpm spike` printed ALLOW and DENY on plain Node, Vitest 5 loads the package with the default config, and a Vite 8 build bundles it. The first cold authorization took about 22 ms, over the 20 ms default, so the code uses `authorizeWithLimits`.
- **DR-2, MCP SDK v2.** `@modelcontextprotocol/server` and `client` 2.4.0 with zod 4.6.7. An in-process client and server pair listed and called a tool.
- **DR-3, Node flags.** None needed. Biscuit prints `biscuit-wasm loading` to stdout on import, which would corrupt a stdio MCP stream. The authority package's loader now redirects it (`9d60370`).
- **DR-4, Node 24.11.1.** Installed locally, all evidence gathered on it, and `.nvmrc` is `24`.

## Workflow

- **Design-first.** For 16 of 17 specs `design.md` came first, then `requirements.md`, then `tasks.md`. Journal entries repeatedly cite the design's property statements and contracts as the source for tests, for example Property 5 (transport parity) in `2026-11-25-engine-remote-rules-8.4.md`.
- **Mockups before code.** `dashboard-visuals` ran two mockup rounds and the author picked `v02-conspiracy-corkboard.html`, then the spec required full-fidelity copy and a parity check (`d7bfd24`, `ddc72a5`, `ddc1e94`).
- **Property-based testing.** fast-check properties are named in each design (for example Property 4 in `project-foundation` 8.6, which runs Biscuit authorization over many inputs and checks the time-limit risk R11). The shared setup is `packages/test-setup`, and CI sets `FC_NUM_RUNS=200`.
- **Fail-closed review.** The author's security override on budgets (item 1 of "Bugs the specs and properties caught") is an example of a human decision that changed a design.

TODO(author): describe how you reviewed Kiro's output and when you overrode it, beyond the one recorded case.

## Parallel task waves

Each spec's `tasks.md` ends with a JSON dependency graph of waves, for example in `submission-prep` wave 1 holds tasks 1.2, 1.3, 3.2, and 4.1, which can run in parallel. Journal entries show two effects of running tasks at the same time:

- A shared index: the first commit of local-console task 2.8 swept in files another task had already staged (`2026-12-01-local-console-2.8.md`).
- A shared build: typecheck failed in `cli.ts` during task 1.2 because of parallel task 1.1 (`2026-11-26-local-console-1.2.md`). Later tasks commit by explicit path (`tech.md`, "Git commits").

TODO(author): say how many tasks you ran in parallel at once and what you gained, if you want a number. The repo does not record it.

## Open items for the author

- Fill each `TODO(author):` above or delete it.
- Check each journal and commit citation still exists before submitting.
- Confirm the Kiro features list on the submission form matches this document.
