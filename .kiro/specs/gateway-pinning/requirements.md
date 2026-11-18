# Requirements Document

## Introduction

This spec makes `@uninvited/gateway` a working MCP gateway for check 1, tool identity. Agents connect over stdio; the gateway starts configured upstream servers, proxies only tool traffic, and enforces `uninvited.lock`. It adds the `approve`, `diff`, and `status` commands, a Kiro `SessionStart` routing check, and a documented `mcp.json` example. The authority check (Biscuit), tokens, HTTP listening, scenarios, and the dashboard are later specs; this spec leaves a typed slot for the authority check.

## Glossary

- **Gateway**: The MCP server that `uninvited serve` runs toward agents, built by `createGateway` in `@uninvited/gateway`.
- **Upstream**: A configured MCP server that the Gateway reaches as an MCP client.
- **Alias**: The short lowercase name of an Upstream in the config, matching `^[a-z][a-z0-9]{0,15}$`.
- **Prefixed_Name**: `<alias>__<tool>`, the tool name an agent sees.
- **Config_Loader**: `parseConfig` and `loadConfig`, which read `uninvited.config.json`.
- **Lockfile**: The `uninvited.lock` file. **Lock_Store** is `readLock`, `writeLockAtomic`, `parseLock`, and `serializeLock`.
- **Pin**: A Lockfile entry for a server identity or a tool, in state `pending`, `approved`, or `quarantined`.
- **Pin_Evaluator**: `evaluateTool`, `evaluateIdentity`, `recordObservation`, and `approveServer`.
- **Decision_Engine**: `decideCall`, which combines the identity check and an optional authority check with `combineVerdicts`.
- **Authority_Check**: The optional check supplied through the `authority` option; absent in this spec.
- **Audit_Log**: The JSONL file written by `createFileAuditSink`.
- **Upstream_Manager**: `resolveIdentity`, `listAllTools`, and the connector that opens Upstream transports.
- **CLI**: The `uninvited` command, `runCli`.
- **Routing_Checker**: The script `scripts/hooks/check-mcp-routing.mjs`.
- **Test_Setup**: The package `@uninvited/test-setup` holding the shared fast-check setup file.
- **Dirty_Flag**: A per-Upstream flag set when the Upstream sends `notifications/tools/list_changed`.

## Requirements

### Requirement 1: Configuration

**User Story:** As a user, I want one validated config file that lists my upstream servers, so that a typo is caught before anything starts.

#### Acceptance Criteria

1. WHEN the Config_Loader receives a config text, THE Config_Loader SHALL validate it with a strict schema and return servers each holding an Alias and either stdio settings (`command`, `args`, `env`, `cwd`, `identityDir`) or an `http` `url`.
2. IF the config has an unknown key, a duplicate Alias, an Alias that does not match the Alias pattern, no servers, more than 20 servers, or more than 64 `args` for a server, THEN THE Config_Loader SHALL throw a `ConfigError`.
3. IF a stdio server has neither `identityDir` nor an `npx` or `npx.cmd` command, THEN THE Config_Loader SHALL throw a `ConfigError`.
4. IF the config file is larger than 256 KiB or is not valid JSON, THEN THE Config_Loader SHALL throw a `ConfigError`.
5. THE Config_Loader SHALL resolve `lockfile`, `auditLog`, `cwd`, and `identityDir` against the directory of the config file and default them to `uninvited.lock` and `.uninvited/audit.jsonl`.

### Requirement 2: Tools-only proxy

**User Story:** As a user, I want the gateway to expose only tool traffic under prefixed names, so that no other MCP feature bypasses the checks.

#### Acceptance Criteria

1. THE Gateway SHALL advertise only the `tools` capability, with `listChanged` set.
2. WHEN an agent sends `initialize` or `ping`, THE Gateway SHALL answer as the protocol requires.
3. IF an agent sends any request other than `initialize`, `ping`, `tools/list`, or `tools/call`, THEN THE Gateway SHALL respond with MethodNotFound and write an Audit_Log event of kind `method`.
4. WHEN the Gateway lists tools, THE Gateway SHALL return each tool under its Prefixed_Name.
5. FOR ALL valid Aliases and tool names whose Prefixed_Name is at most 128 characters, splitting the Prefixed_Name at its first `__` SHALL return the original Alias and tool name.
6. THE Gateway source files SHALL contain no `console.log`, `console.info`, `console.debug`, `process.stdout`, or static import of `@biscuit-auth/biscuit-wasm`, so that stdout carries only JSON-RPC.

### Requirement 3: Decision function and authority slot

**User Story:** As a maintainer, I want every call to pass one decision function, so that the authority check can be added later without changing the proxy.

#### Acceptance Criteria

1. WHEN the Gateway receives `tools/call`, THE Decision_Engine SHALL return a verdict of ALLOW or DENY with reason codes.
2. THE Decision_Engine SHALL compute the verdict with `combineVerdicts` over the identity check result and, when an Authority_Check is supplied, its result.
3. IF a check throws, THEN THE Decision_Engine SHALL return DENY with reason `identity_error`.
4. WHEN the Gateway receives `tools/call` for a name that does not split into a configured Alias and a tool, or for an Upstream that is not connected, THE Gateway SHALL deny the call with reason `tool_unknown` and not contact any Upstream.
5. THE Gateway SHALL forward a `tools/call` to an Upstream only when the Decision_Engine returns ALLOW.

### Requirement 4: Lockfile

**User Story:** As a user, I want a readable, stable lockfile of what I approved, so that I can review and commit it.

#### Acceptance Criteria

1. THE Lock_Store SHALL serialize a Lockfile as JSON with 2-space indentation, keys sorted by code unit, and a trailing newline.
2. FOR ALL valid Lockfiles, parsing the serialized text SHALL return an equal Lockfile, and serializing it again SHALL return the same text.
3. WHEN a Pin is `approved` or `quarantined`, THE Lock_Store SHALL store its approved fingerprint and approved definition, and `parseLock` SHALL reject a Pin whose fingerprint is not `fingerprintTool` of its definition.
4. WHEN the Lock_Store writes a Lockfile, THE Lock_Store SHALL write a temporary file in the same directory and rename it over the target, and SHALL leave no temporary file after a success or failure.
5. IF the Lockfile does not exist, THEN THE Lock_Store SHALL return an empty Lockfile.
6. IF the Lockfile is unreadable or invalid, THEN THE Lock_Store SHALL throw a `LockError`, and THE Gateway SHALL list no tools and deny every call with reason `lock_invalid` without overwriting the file.

### Requirement 5: Server identity at start

**User Story:** As a user, I want a server whose code changed to be stopped before it runs, so that a swapped binary cannot act under an old approval.

#### Acceptance Criteria

1. WHEN the Gateway starts an Upstream, THE Upstream_Manager SHALL compute its server identity before launching it, from the hash of the files in `identityDir` or from the `npx` arguments.
2. IF the identity cannot be computed, THEN THE Gateway SHALL not launch the Upstream and SHALL record reason `identity_error` in the Audit_Log.
3. IF the computed identity differs from an approved identity Pin, THEN THE Pin_Evaluator SHALL move the identity Pin to `quarantined`, THE Gateway SHALL not launch the Upstream, and every tool of that Upstream SHALL be treated as `quarantined`.
4. IF the identity Pin is absent or `pending`, THEN THE Gateway SHALL not launch the Upstream and SHALL treat every tool of that Upstream as `pending`.
5. WHEN the computed identity equals the approved identity Pin, THE Gateway SHALL launch the Upstream through the connector.
6. THE Gateway SHALL write one Audit_Log event of kind `identity` per Upstream at start.

### Requirement 6: Pin enforcement at list time

**User Story:** As a user, I want unapproved and changed tools to stay out of my agent's tool list, so that a poisoned description never reaches the model.

#### Acceptance Criteria

1. WHEN an agent sends `tools/list`, THE Gateway SHALL return only tools whose evaluated state is `approved`.
2. FOR ALL tool definitions, Pin states, and identity states, THE Pin_Evaluator SHALL return `approved` if and only if the identity is approved and equal, the tool Pin is `approved`, and the fingerprint of the current definition equals the Pin fingerprint.
3. WHEN an approved tool's current fingerprint differs from its Pin, THE Pin_Evaluator SHALL move that Pin to `quarantined`, keep the approved fingerprint and definition, and record the current fingerprint as `seen`.
4. WHILE a tool Pin is `quarantined`, THE Pin_Evaluator SHALL keep the tool `quarantined` even when its current definition equals the approved definition, until `approve` runs.
5. WHEN the Pin_Evaluator sees a tool with no Pin, THE Pin_Evaluator SHALL record a `pending` Pin with the current fingerprint as `seen`.
6. THE Gateway SHALL write one Audit_Log event of kind `list` holding the number of tools listed and hidden.

### Requirement 7: Pin enforcement at call time

**User Story:** As a user, I want a call to be blocked when its tool changed, with a clear message, so that I know whom I did not invite.

#### Acceptance Criteria

1. WHEN the Gateway receives `tools/call` for a configured Alias, THE Gateway SHALL re-list that Upstream and evaluate the named tool against a freshly read Lockfile before deciding.
2. IF the tool is absent from the re-list, or its state is `pending` or `quarantined`, THEN THE Gateway SHALL deny the call without forwarding it.
3. IF a call is denied because the tool changed or is quarantined, THEN THE Gateway SHALL return an MCP result with `isError` true whose text includes "Not who you invited" and the names of the changed fields, and SHALL NOT include the changed values.
4. IF a call is denied because the identity changed, THEN THE Gateway SHALL return an MCP result with `isError` true whose text includes "Not who you invited" and the Alias.
5. WHEN an Upstream sends `notifications/tools/list_changed`, THE Gateway SHALL set the Dirty_Flag at once, re-list the Upstream, re-evaluate its tools against the Lockfile, write an Audit_Log event of kind `refresh`, clear the Dirty_Flag, and send `notifications/tools/list_changed` to the agent.
6. WHILE the Dirty_Flag of an Upstream is set, THE Gateway SHALL deny every call to that Upstream with reason `relist_required`.
7. FOR ALL sequences of list, call, tool-change, and approve events, THE Gateway SHALL forward a `tools/call` to an Upstream if and only if the tool's Pin is `approved` and equals the Upstream's current definition (property P3).

### Requirement 8: Audit log

**User Story:** As a user, I want a structured log of every list and call, so that I can review what the gateway decided without it leaking secrets.

#### Acceptance Criteria

1. WHEN the Gateway handles `tools/call`, THE Audit_Log SHALL receive one JSON line with `v`, `ts`, `kind`, `alias`, `tool`, `verdict`, `reasons`, the tool fingerprint, and `argsDigest`.
2. WHEN a call is denied because a tool changed, THE Audit_Log event SHALL include the `diffTools` output, each value as canonical JSON cut to 200 characters.
3. THE Gateway SHALL compute `argsDigest` as the first 16 hex characters of an HMAC-SHA256 over the canonical arguments, keyed with random bytes generated once per process.
4. FOR ALL tool arguments, THE Audit_Log event SHALL NOT contain any argument value, any `env` value, any upstream error text, or any tool result.
5. IF writing an Audit_Log event fails, THEN THE Gateway SHALL write a message to stderr and continue handling the request.

### Requirement 9: CLI approve, diff, status

**User Story:** As a user, I want commands to approve tools and see what changed, so that I control what the gateway lets through.

#### Acceptance Criteria

1. WHEN `uninvited approve <alias>` runs, THE CLI SHALL start the Upstream once, list its tools, pin its identity and all current tools as `approved` with fingerprint and definition, write the Lockfile atomically, print the pinned fingerprints and the field changes from any earlier approval, and exit 0.
2. WHEN `uninvited approve <alias> <tool>` runs and the identity Pin is approved and equal, THE CLI SHALL pin only that tool and exit 0.
3. IF `approve <alias> <tool>` runs and the identity Pin is not approved and equal, THEN THE CLI SHALL write nothing, print one message to stderr, and exit 2.
4. WHEN `uninvited diff <alias> [tool]` runs, THE CLI SHALL print, for each tool that is not `approved`, its state and one `~ <field>: <before> -> <after>` line per field from `diffTools` of the pinned and current definitions, and exit 1 if any difference exists, otherwise 0.
5. IF the identity Pin is not approved and equal, THEN `diff` and `status` SHALL print the identity state and SHALL NOT start the Upstream.
6. WHEN `uninvited status` runs, THE CLI SHALL print one line per server and tool with its state and exit 0 if every Pin is approved and equal, otherwise 1.
7. IF a command receives an unknown command, alias, or tool, a bad config, or an unusable Lockfile, THEN THE CLI SHALL print nothing to stdout, print one message to stderr, and exit 2.
8. IF an Upstream cannot be connected or listed, THEN THE CLI SHALL leave the Lockfile unchanged and exit 3.

### Requirement 10: Kiro routing check, example config, and shared test setup

**User Story:** As a Kiro user, I want a warning when an MCP server bypasses the gateway, so that I do not trust a tool that has no pinning.

#### Acceptance Criteria

1. WHEN a Kiro session starts, THE Routing_Checker SHALL read `.kiro/settings/mcp.json` and print one warning line on stdout listing every enabled server that is not routed through `uninvited.mjs serve` or an `uninvited` command.
2. IF every enabled server is routed, or the file does not exist, THEN THE Routing_Checker SHALL print nothing.
3. IF the file is not valid JSON or has no `mcpServers` object, THEN THE Routing_Checker SHALL print one warning line saying routing was not checked.
4. THE Routing_Checker SHALL exit 0 on every path, including a thrown error.
5. THE Routing_Checker SHALL use only Node built-in modules.
6. THE README SHALL contain a "Use with Kiro" section with an example `mcp.json` entry that runs `uninvited serve` over stdio and the user steps to copy it, build, and approve.
7. THE repository SHALL contain `.kiro/hooks/check-mcp-routing.json`, a `SessionStart` hook that runs `node scripts/hooks/check-mcp-routing.mjs`.
8. THE Test_Setup SHALL provide the `FC_NUM_RUNS` setup file used by the core, gateway, and spikes Vitest configs, and the repository SHALL contain no other copy of it.
