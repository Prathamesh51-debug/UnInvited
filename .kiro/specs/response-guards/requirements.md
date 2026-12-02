# Requirements Document

## Introduction

UnInvited already blocks calls whose tool identity or invitation (Biscuit capability token) is wrong. This spec adds five guards for attacks that pass both checks: a taint rule that breaks the "lethal trifecta" (private data read, untrusted content, outbound action), a secret blocker on outgoing arguments, removal of hidden Unicode tag text from results and tool definitions, defusing of image links in results, and default code pinning with an unpinned-`npx` warning. It also adds `docs/where-it-fits.md` and attack-suite cases that include the misses.

Decisions that bind the requirements (red-team findings, accepted by the user):

- A config section that is absent keeps today's behavior. `taint`, `secretGuard`, and `linkGuard` are off when absent. `uninvited init` writes the recommended values (`secretGuard.enabled: true`, `linkGuard.mode: "images"`) into new configs only. When `linkGuard` is present without `mode`, the mode is `images`.
- Hidden-text removal has no setting. It removes only Unicode tag characters outside valid emoji tag sequences, so it has no known legitimate loss.
- Zero-width characters, byte order marks, and bidi marks are never removed. The risk scanner reports them in tool definitions instead.
- Fingerprints are computed on the original upstream definition. Pinning does not change.
- Every guard is labeled in the docs as a partial control. The secret blocker is a "careless leak" check. Links the model writes itself are not covered. Reads that the agent does outside MCP are not seen by the taint rule.

## Glossary

- **Gateway**: The UnInvited MCP proxy in `packages/gateway` (`createGateway` in `proxy.ts`), used by `serve`, `serve --http`, and hosted workspace gateways.
- **Taint_Rule**: The config section `taint` and the behavior it drives.
- **Taint_Config**: The parsed `taint` section: `mode` (`approve` or `deny`), `sources`, `sinks`, `unlabeled` (`ignore` or `sink`), optional `presets`, and optional `allowAfterTaint`.
- **Tool_Pattern**: A string `alias/tool` or `alias/*`, with the same syntax and matching as an Approval_Rule tool pattern.
- **Source_Tool**: A tool that matches a pattern in `sources` (or a source pattern of a selected preset).
- **Sink_Tool**: A tool that matches a pattern in `sinks` (or a sink pattern of a selected preset), or an unlabeled tool treated as a sink under `unlabeled: "sink"`.
- **Unlabeled_Tool**: A tool that matches no source pattern and no sink pattern.
- **Risky_Server**: A server that uses the `http` transport, or a stdio server whose identity is unpinned (no `identityDir` and no pin in `uninvited.lock`).
- **Taint_State**: A per-Gateway boolean held in memory. It starts clear, becomes set after a Source_Tool call returns, and stays set until the Gateway process ends or the Gateway is rebuilt.
- **Taint_Preset**: A built-in set of source and sink patterns for a known server (`github`, `sentry`, `supabase`, `slack`, `crypt`, `mail`), selected by `taint.presets`.
- **Approval_Gate**: The existing human-approval check that holds a call until a person decides (spec `human-approval`).
- **Secret_Detector**: The pure function in `packages/core` that finds credential-shaped strings in tool-call arguments.
- **Secret_Guard**: The config section `secretGuard` (`enabled`, `allowTools`) and the Gateway step that applies the Secret_Detector before forwarding.
- **Secret_Finding**: A record holding a rule name and a top-level argument name. It never holds the matched text.
- **Hidden_Text_Stripper**: The pure function in `packages/core` that removes Unicode tag characters U+E0000 to U+E007F that are not part of a valid emoji tag sequence.
- **Emoji_Tag_Sequence**: U+1F3F4 followed by one or more tag characters from U+E0020 to U+E007E and ending with U+E007F (for example the England flag).
- **Link_Defuser**: The pure function in `packages/core` that rewrites images, and optionally link queries, in result text.
- **Link_Guard**: The config section `linkGuard` (`mode`: `off`, `images`, or `images-and-queries`; `allowHosts`) and the Gateway step that applies the Link_Defuser.
- **Result_Guards**: The Hidden_Text_Stripper and the Link_Defuser applied to a `tools/call` result before it reaches the agent.
- **Text_Surface**: A string location that Result_Guards visit: `content[].text` of text items, `content[].resource.text` of embedded resources, every string value in `structuredContent`, a tool `description`, and the `description` and `title` of every property in a tool `inputSchema`.
- **Risk_Scanner**: `scanTool` in `packages/core/src/risk-scan.ts`.
- **Pin_Default_Helper**: The function that computes a suggested `identityDir` for a local stdio server.
- **Pin_Warning**: A message that a stdio server runs `npx`, `pnpm dlx`, or `bunx` with a package that has no exact version.
- **Reason_Code**: A member of the `ReasonCode` union in `packages/gateway/src/decision.ts`.
- **Attack_Suite**: The named cases in `packages/scenarios/src/attack/cases/` and the report `docs/attack-results.md`.
- **Where_It_Fits_Doc**: `docs/where-it-fits.md`.

## Requirements

### Requirement 1: Taint configuration

**User Story:** As a gateway operator, I want to declare which tools read untrusted or private data and which tools send data out, so that the gateway can break the read-then-send chain.

#### Acceptance Criteria

1. WHERE the config has no `taint` section, THE Gateway SHALL behave exactly as it did before this spec for taint.
2. WHERE the config has a `taint` section, THE Config_Parser SHALL accept the keys `mode`, `sources`, `sinks`, `unlabeled`, `presets`, and `allowAfterTaint`, and SHALL reject every other key with a ConfigError that names the key.
3. WHERE the config has a `taint` section, THE Config_Parser SHALL require `mode` to be `approve` or `deny`.
4. WHERE the `taint` section omits `unlabeled`, THE Config_Parser SHALL set `unlabeled` to `ignore`.
5. IF a `sources`, `sinks`, or `allowAfterTaint` entry is not a valid Tool_Pattern, or the lists together hold more than 200 patterns, THEN THE Config_Parser SHALL throw a ConfigError that names the field.
6. IF a Tool_Pattern names an alias that is not in `servers`, THEN THE Config_Parser SHALL throw a ConfigError that names the alias.
7. IF `presets` names an unknown preset, or a preset whose alias is not in `servers`, THEN THE Config_Parser SHALL throw a ConfigError that names the preset.
8. THE Config_Parser SHALL accept a tool that appears in both `sources` and `sinks`.
9. IF the `taint` section contains a NUL character in any string, THEN THE Config_Parser SHALL throw a ConfigError.

### Requirement 2: Taint tracking and enforcement

**User Story:** As a gateway operator, I want a session that has read from a source to be unable to use a sink without a person or a policy deciding, so that injected instructions cannot move private data out.

#### Acceptance Criteria

1. WHEN an allowed call to a Source_Tool returns a result from the upstream server, THE Gateway SHALL set the Taint_State.
2. WHEN a call to a Source_Tool is denied, THE Gateway SHALL leave the Taint_State unchanged.
3. WHILE the Taint_State is set, THE Gateway SHALL keep it set until the Gateway is closed or rebuilt.
4. THE Gateway SHALL expose no tool, method, or argument through which an agent can clear the Taint_State.
5. WHILE the Taint_State is set and the mode is `deny`, WHEN identity and authority both allow a call to a Sink_Tool that is not in `allowAfterTaint`, THE Gateway SHALL deny the call with the reason `taint_sink_denied`.
6. WHILE the Taint_State is set and the mode is `approve`, WHEN identity and authority both allow a call to a Sink_Tool that is not in `allowAfterTaint`, THE Gateway SHALL hand the call to the Approval_Gate as a call that must be held, even when no Approval_Rule matches it.
7. WHEN the Approval_Gate holds a call because of the Taint_Rule, THE Gateway SHALL record the Reason_Code `taint_hold` on the hold's request audit line and event.
8. IF the mode is `approve` and no Approval_Gate is available, THEN THE Gateway SHALL deny a tainted Sink_Tool call with the reason `approval_unavailable`.
9. WHILE the Taint_State is clear, THE Gateway SHALL apply no taint decision to any call.
10. WHILE the Taint_State is set, THE Gateway SHALL give a call to a tool that is both a Source_Tool and a Sink_Tool the same treatment as any other Sink_Tool call.
11. THE Gateway SHALL run the Taint_Rule only after the identity check and the authority check both allow the call, in the same position as the Approval_Gate.
12. THE Gateway SHALL never turn a DENY from the identity check, the authority check, or the Approval_Gate into an ALLOW because of the Taint_Rule.
13. WHEN the Approval_Gate releases a call that the Taint_Rule held, THE Gateway SHALL run both checks again with a fresh tool list and lock before forwarding, and SHALL charge call budgets only on that second pass.
14. THE Gateway SHALL keep one Taint_State per Gateway instance, so each hosted workspace Gateway has its own Taint_State.
15. WHEN a Gateway serves several clients (as `serve --http` does), THE Gateway SHALL share one Taint_State across those clients.
16. THE Gateway SHALL put only the alias, the tool name, and a Reason_Code in the events, audit lines, and deny text that the Taint_Rule produces.

### Requirement 3: Presets, unlabeled tools, and the both-source-and-sink exception

**User Story:** As a gateway operator, I want ready-made labels for common servers and a way to treat unknown tools as sinks, so that the rule works without a long hand-written list and a malicious server's own tool cannot slip through.

#### Acceptance Criteria

1. WHERE `presets` lists a known preset, THE Taint_Rule SHALL add that preset's source and sink patterns, rewritten to the preset's alias, to the sources and sinks of the Taint_Config.
2. THE Gateway SHALL ship Taint_Presets for `github`, `sentry`, `supabase`, `slack`, `crypt`, and `mail`.
3. WHERE `unlabeled` is `sink`, THE Taint_Rule SHALL treat every Unlabeled_Tool on a Risky_Server as a Sink_Tool.
4. WHERE `unlabeled` is `ignore`, THE Taint_Rule SHALL treat every Unlabeled_Tool as neither a source nor a sink.
5. WHERE `unlabeled` is `sink`, THE Taint_Rule SHALL leave an Unlabeled_Tool on a server that is not a Risky_Server unlabeled.
6. WHEN a tool matches a pattern in `allowAfterTaint`, THE Taint_Rule SHALL not hold or deny that tool because of the Taint_State.
7. THE docs SHALL state that a tool that is both a Source_Tool and a Sink_Tool is held on each call after the first, and SHALL show the `allowAfterTaint` exception for it.
8. THE docs SHALL state that the Taint_Rule does not see reads that the agent performs outside MCP, and that `serve --http` shares one Taint_State across all of its clients.

### Requirement 4: Secret detection

**User Story:** As a user, I want credential-shaped strings found in tool-call arguments, so that a careless or injected call cannot send a key to a server.

#### Acceptance Criteria

1. THE Secret_Detector SHALL be a pure function exported from `@uninvited/core` that takes tool-call arguments and returns a list of Secret_Findings.
2. THE Secret_Detector SHALL detect a PEM private key header, an AWS access key id (`AKIA` or `ASIA` followed by 16 uppercase letters or digits), a GitHub token (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, or `github_pat_` prefix with a token body), an `sk-` or `sk-ant-` key, a Slack token (`xox` followed by `a`, `b`, `p`, `r`, or `s`, then `-`), and a `.env`-style block of at least 3 lines of `UPPER_NAME=value`.
3. THE Secret_Detector SHALL scan string values recursively through objects and arrays.
4. THE Secret_Detector SHALL stop at a depth of 8, at 2000 nodes, and at 262144 scanned characters in total, and SHALL return the findings it has when it stops.
5. THE Secret_Detector SHALL treat the AWS documentation example key `AKIAIOSFODNN7EXAMPLE` like any other AWS access key id.
6. THE Secret_Detector SHALL return each Secret_Finding as a rule name and the top-level argument name, and no part of the matched text.
7. THE Secret_Detector SHALL return an empty list for arguments that are not an object, array, or string.
8. IF the arguments hold a hostile getter, a cycle, or a value that makes the scan throw, THEN THE Secret_Detector SHALL return the findings it has and SHALL not throw.
9. FOR ALL arguments, THE Secret_Detector SHALL return the same findings when run twice on the same input (determinism).

### Requirement 5: Secret blocker on outgoing calls

**User Story:** As a gateway operator, I want the gateway to refuse a call that carries a secret in its arguments, so that a key does not leave the machine by accident.

#### Acceptance Criteria

1. WHERE the config has no `secretGuard` section, THE Gateway SHALL not scan arguments.
2. WHERE the config has a `secretGuard` section, THE Config_Parser SHALL accept only the keys `enabled` (boolean) and `allowTools` (a list of Tool_Patterns), and SHALL reject every other key with a ConfigError.
3. IF a `secretGuard.allowTools` entry is not a valid Tool_Pattern, THEN THE Config_Parser SHALL throw a ConfigError that names the field.
4. WHERE `secretGuard.enabled` is true, WHEN the identity check and the authority check both allow a `tools/call` and the tool does not match `allowTools`, THE Gateway SHALL run the Secret_Detector on the arguments before forwarding.
5. IF the Secret_Detector returns at least one Secret_Finding for a call, THEN THE Gateway SHALL deny the call with the reason `secret_in_arguments`, spend no call budget, and forward nothing.
6. THE Gateway SHALL put only the alias, the tool name, the rule name, and the argument name in the audit line, event, and deny text for a `secret_in_arguments` denial.
7. WHEN `uninvited init` writes a new starter config, THE init command SHALL include `secretGuard` with `enabled` set to true and an empty `allowTools`.
8. THE docs SHALL describe the Secret_Guard as a "careless leak" check, SHALL list base64 encoding, splitting a value across fields, and other encodings as bypasses, SHALL list false positives, and SHALL show the `allowTools` exception.
9. THE Gateway SHALL apply the Secret_Guard on the same code path for `serve`, `serve --http`, and hosted workspace Gateways.

### Requirement 6: Hidden text removal function

**User Story:** As a user, I want invisible tag-character text removed from what my agent reads, so that instructions cannot be hidden from me in a result or tool description.

#### Acceptance Criteria

1. THE Hidden_Text_Stripper SHALL be a pure function exported from `@uninvited/core` that takes a string and returns a string.
2. THE Hidden_Text_Stripper SHALL remove every code point from U+E0000 to U+E007F that is not part of an Emoji_Tag_Sequence.
3. THE Hidden_Text_Stripper SHALL keep every Emoji_Tag_Sequence unchanged.
4. THE Hidden_Text_Stripper SHALL keep every other code point, in its original order, including zero-width joiners, zero-width non-joiners, byte order marks, and bidi marks.
5. WHEN a tag character follows U+1F3F4 but the run does not end with U+E007F, THE Hidden_Text_Stripper SHALL remove the tag characters of that run and keep U+1F3F4.
6. THE Hidden_Text_Stripper SHALL return the same string when it is applied to its own output (idempotence).
7. THE Hidden_Text_Stripper SHALL return an input string with no tag characters unchanged, as the same value.
8. THE core package SHALL export a deep sanitizer that applies a string function to every string value in a JSON-like value, stops at a depth of 32 and 20000 nodes, leaves keys and non-string values unchanged, and does not throw.

### Requirement 7: Hidden text removal applied, and scanner reporting

**User Story:** As a user, I want the gateway to strip tag characters from results and tool definitions while the risk scanner still reports the other invisible characters, so that real text in other scripts stays intact and I still see warnings.

#### Acceptance Criteria

1. WHEN the Gateway returns a `tools/call` result to the agent, THE Gateway SHALL apply the Hidden_Text_Stripper to every Text_Surface of the result.
2. WHEN the Gateway lists tools for the agent, THE Gateway SHALL apply the Hidden_Text_Stripper to each tool `description` and to the `description` and `title` of each property in each `inputSchema`.
3. THE Gateway SHALL compute every fingerprint, lock entry, and diff from the original upstream definition and not from the stripped definition.
4. THE Gateway SHALL leave tool names, argument keys, and result fields outside the Text_Surfaces unchanged.
5. THE Gateway SHALL apply the same hidden-text steps on the `serve`, `serve --http`, and hosted paths.
6. WHEN the Risk_Scanner finds a Unicode tag character in a tool string, THE Risk_Scanner SHALL report an `invisible_char` finding with severity `high`.
7. WHEN the Risk_Scanner finds a bidi control character in U+202A to U+202E or U+2066 to U+2069 in a tool string, THE Risk_Scanner SHALL report an `invisible_char` finding with severity `high`.
8. WHEN the Risk_Scanner finds only zero-width characters (U+200B, U+200C, U+200D, U+2060, or U+FEFF) in a run, THE Risk_Scanner SHALL report an `invisible_char` finding with severity `medium`.
9. WHEN a run holds characters of several of these classes, THE Risk_Scanner SHALL report the highest severity among them.
10. THE Risk_Scanner SHALL keep reporting every other control, format, line-separator, and paragraph-separator run, other than tab, newline, and carriage return, with severity `high` as before.
11. THE Risk_Scanner SHALL keep its excerpts escaped and free of raw invisible characters.

### Requirement 8: Link defusing function

**User Story:** As a user, I want image links removed from tool results, so that a result cannot make a client fetch a URL that carries my data.

#### Acceptance Criteria

1. THE Link_Defuser SHALL be a pure function exported from `@uninvited/core` that takes a string, a mode (`off`, `images`, or `images-and-queries`), and an `allowHosts` list, and returns a string.
2. WHEN the mode is `images`, THE Link_Defuser SHALL replace each markdown inline image `![alt](url)`, each reference-style image `![alt][id]`, and each HTML `<img>` tag with the text `[image removed: <host>]`, where `<host>` is the lowercase host of the URL, or `[image removed]` when no host can be read.
3. WHEN the mode is `images-and-queries`, THE Link_Defuser SHALL also remove the query string and the fragment from each markdown link URL and each bare `http` or `https` URL.
4. WHEN the mode is `off`, THE Link_Defuser SHALL return the input unchanged.
5. WHERE the host of a URL is in `allowHosts`, THE Link_Defuser SHALL leave that image or URL unchanged.
6. THE Link_Defuser SHALL return the same string when it is applied to its own output (idempotence).
7. THE Link_Defuser SHALL return a string with no `http` or `https` URL, no markdown image, and no `<img` tag unchanged, as the same value.
8. WHEN the mode is `images` or `images-and-queries`, THE Link_Defuser SHALL return text in which no markdown inline image and no `<img` tag with a non-allowed host remains.
9. THE Link_Defuser SHALL bound its work to the first 1048576 characters of an input and SHALL not use a regular expression with backtracking that grows faster than linearly.
10. THE docs SHALL state that links the model writes itself are not covered, and that path and subdomain exfiltration (`evil.com/<data>.png`, `<data>.evil.com`) is not stopped by query stripping.

### Requirement 9: Link guard wiring

**User Story:** As a gateway operator, I want link defusing to be configurable and to touch only results, so that legitimate signed URLs and arguments keep working.

#### Acceptance Criteria

1. WHERE the config has no `linkGuard` section, THE Gateway SHALL not change links in results.
2. WHERE the config has a `linkGuard` section, THE Config_Parser SHALL accept only the keys `mode` and `allowHosts`, and SHALL reject every other key with a ConfigError.
3. WHERE the `linkGuard` section omits `mode`, THE Config_Parser SHALL set `mode` to `images`.
4. IF a `linkGuard.allowHosts` entry is not a lowercase host name or an IP literal without a port, scheme, or path, or the list holds more than 100 entries, THEN THE Config_Parser SHALL throw a ConfigError that names the field.
5. WHERE `linkGuard.mode` is not `off`, WHEN the Gateway returns a `tools/call` result, THE Gateway SHALL apply the Link_Defuser to the text of text items, the text of embedded resources, and every string value in `structuredContent`.
6. THE Gateway SHALL never apply the Link_Defuser to tool-call arguments, tool descriptions, or tool names.
7. WHEN `uninvited init` writes a new starter config, THE init command SHALL include `linkGuard` with `mode` set to `images`.
8. THE Gateway SHALL apply the Link_Guard on the same code path for `serve`, `serve --http`, and hosted workspace Gateways.
9. THE docs SHALL explain why the default mode is `images` and not `images-and-queries`: tools legitimately return presigned URLs, pagination cursors, and OAuth links that carry query strings.

### Requirement 10: Default code pinning

**User Story:** As a user who adds a local stdio server, I want the config to pin the server's code folder by default, so that a change to the server's own files shows up as "Not who you invited".

#### Acceptance Criteria

1. WHEN a stdio server entry has `command` `node` (or `node.exe`) and a first non-flag argument that is a path to an existing file inside the workspace, THE Pin_Default_Helper SHALL return a suggested `identityDir`.
2. THE Pin_Default_Helper SHALL choose the nearest ancestor directory of that file that holds a `package.json` and is inside the workspace, and SHALL choose the directory of the file when none exists or when that ancestor is the workspace root.
3. IF the resolved real path of the file or the chosen directory lies outside the workspace, THEN THE Pin_Default_Helper SHALL return no suggestion and a reason code.
4. IF the chosen directory holds more than 2000 files after the `hash-files` exclusions, or does not exist, THEN THE Pin_Default_Helper SHALL return no suggestion and a reason code.
5. WHEN `uninvited init` or `scripts/setup.mjs` creates a config entry for a local `node` stdio server that has no `identityDir`, THE command SHALL write the suggested `identityDir` into the new entry.
6. THE init command and the setup script SHALL never change an existing config file without `--force`, and SHALL never add or change an `identityDir` in an existing server entry.
7. WHERE a stdio server entry already has an `identityDir`, THE Pin_Default_Helper SHALL return that entry unchanged.
8. THE docs SHALL state that `hash-files` skips `node_modules` and rejects more than 2000 files, so a compromised dependency is not caught by `identityDir`, and that pinning an exact version is the main protection against an auto-updated malicious package version.

### Requirement 11: Unpinned `npx` warning

**User Story:** As a user, I want a warning when a server is launched with an unpinned `npx` package, so that an auto-updated malicious version does not run unnoticed.

#### Acceptance Criteria

1. WHEN a stdio server runs `npx`, `npx.cmd`, `pnpm dlx`, or `bunx` and the package argument has no `@<exact version>` suffix, THE Pin_Warning_Check SHALL return a Pin_Warning that names the alias and a suggested form `<package>@<exact version>`.
2. THE Pin_Warning_Check SHALL treat `@latest`, `@next`, a version range (`^`, `~`, `>`, `<`, `*`, `x`), and a dist-tag as unpinned.
3. THE Pin_Warning_Check SHALL treat `<package>@<major>.<minor>.<patch>` with an optional prerelease and build suffix as pinned, including scoped packages (`@scope/name@1.2.3`).
4. THE Pin_Warning_Check SHALL skip option arguments that start with `-` and SHALL take the first remaining argument as the package.
5. THE Pin_Warning_Check SHALL make no network call and SHALL not run `npm view` or any other process.
6. WHEN `uninvited init`, `scripts/setup.mjs`, or `uninvited status` reads a server entry that gets a Pin_Warning, THE command SHALL print the warning on stderr and SHALL not change its exit code.
7. THE Pin_Warning SHALL contain the alias and the package name, and no `env` value, `headers` value, or other argument.

### Requirement 12: Reason codes and surfaces

**User Story:** As a user, I want each new denial to show up with a clear code everywhere reason codes appear, so that I can tell why a call was stopped.

#### Acceptance Criteria

1. THE ReasonCode union SHALL include `taint_hold`, `taint_sink_denied`, and `secret_in_arguments`.
2. THE Gateway SHALL produce deny text for `taint_sink_denied` and `secret_in_arguments` that names the tool and the reason, and no argument value or token text.
3. THE Gateway SHALL include the new Reason_Codes in every place that lists them: events, webhook payload classification, audit types, and the console and dashboard labels.
4. WHEN a webhook payload carries a new Reason_Code, THE webhook payload builder SHALL carry the alias, tool name, and Reason_Code only.
5. THE Gateway SHALL treat an unknown or unreadable `taint`, `secretGuard`, or `linkGuard` value as a ConfigError at load time and not at call time.
6. IF a guard step throws while handling a call, THEN THE Gateway SHALL deny the call with the reason of the step's own check, or with `authority_error` when no specific reason exists, and SHALL not forward an unguarded result.

### Requirement 13: Docs and attack suite

**User Story:** As a judge or user, I want an honest map of what is covered and what is not, with tests that prove the new guards, so that the claims can be checked.

#### Acceptance Criteria

1. THE docs SHALL include `docs/where-it-fits.md` with four Mermaid diagrams: the system with the MCP lane next to shell, files, and npm; one call through identity, authority, approval or taint, secret guard, forward, and result guards; invitation narrowing; and an attack map colored green, yellow, and red.
2. THE attack map SHALL mark taint green when configured, the secret blocker yellow, links yellow with model-written links red, hidden-text tag smuggling green, an npx pin green for pinned local servers, and shell, npm install scripts, direct file reads, and lying output red.
3. THE docs SHALL link the Where_It_Fits_Doc from `README.md`, `docs/overview.md`, and `docs/limits.md`.
4. THE docs SHALL update `docs/limits.md` and the non-goals in `.kiro/steering/product.md` to say that results are now modified for tag characters and images and that UnInvited still does not judge prompts or model output.
5. THE Attack_Suite SHALL include cases for: a taint sink after a source in `deny` mode; a taint sink after a source in `approve` mode; an unlabeled remote sink under `unlabeled: "sink"`; a secret in arguments; a base64-encoded secret as an expected miss; tag-character smuggling in a result; an emoji flag preserved as a control that must be allowed; an image link removed from a result; a model-written link as an expected miss; and an unpinned `npx` warning.
6. WHEN cases are added, THE Attack_Suite SHALL keep every case matching its declared expectation, and THE docs SHALL update `docs/attack-results.md`, the counts in `README.md`, `docs/devpost.md`, `docs/post-drafts.md`, `docs/video-script.md`, and every test that asserts the case count (currently 39, with 35 blocked, 1 allowed control, and 3 expected misses).
7. WHERE the scenarios can be built cheaply, THE scenarios package SHALL add `github-private-leak` (taint) and `ghostsplice` (secret blocker and its bypass) to `pnpm scenario`.
8. THE Gateway SHALL log no argument value, token, matched secret, or header value in any new code path.
