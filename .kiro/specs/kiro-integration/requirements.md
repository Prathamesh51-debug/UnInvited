# Requirements Document

## Introduction

This spec (roadmap Task 12) integrates UnInvited with Kiro: a `PreToolUse` hook for the `write` tool, a Kiro Power, the `uninvited init` command, and a documented demo flow with a manual checklist. The design is in `design.md`. Out of scope: deploy, hardening (Task 13), submission, bring-your-own-key.

## Glossary

- **Write_Guard**: the hook script `scripts/hooks/guard-write.mjs`.
- **Guard_Lib**: `scripts/hooks/guard-write-lib.mjs`, with `toResource`, `extractPath`, and `decide`.
- **Hook_File**: `.kiro/hooks/uninvited-write-guard.json`.
- **Write_Invitation**: an Invitation (Biscuit token) for tool `kiro__write` with resource prefixes, saved in `UNINVITED_WRITE_TOKEN` or `.uninvited/write-token`.
- **Resource**: the workspace-relative POSIX path with a leading `/`, as in the authority spec.
- **Check_Command**: `uninvited check <token> <alias__tool> <path>`.
- **Init_Command**: `uninvited init`.
- **MCP_Entry**: the JSON text `{ "mcpServers": { "uninvited": ... } }` that `init` prints.
- **Power**: the folder `power/` (Kiro Power).
- **Checklist**: the manual verification list in `docs/kiro-demo.md`.
- **Authority**, **Normalizer**, **Invitation**: as defined in the authority spec.

## Requirements

### Requirement 1: Write path decision

**User Story:** As a user, I want Kiro's file writes checked against my invitation, so that an agent writes only where I allowed.

#### Acceptance Criteria

1. WHEN Guard_Lib receives an absolute path under the workspace `cwd`, THE Guard_Lib SHALL return the remainder of the path as the Resource, and for any other absolute path THE Guard_Lib SHALL return `outside_workspace`.
2. WHEN Guard_Lib decides a write, THE Guard_Lib SHALL allow it only if the Check_Command for tool `kiro__write` and that Resource prints `ALLOW` with exit code 0.
3. IF the Normalizer rejects the Resource (dot segment, encoded separator, backslash, control character, or empty segment), THEN THE Guard_Lib SHALL block the write.
4. IF the Resource does not start with a prefix of the Write_Invitation, THEN THE Guard_Lib SHALL block the write.
5. IF the event has no string path, the JSON is invalid, no Write_Invitation exists, or the Check_Command fails or times out, THEN THE Guard_Lib SHALL block the write with a reason that contains no token text.
6. THE Guard_Lib SHALL leave `..` and `.` segments unresolved so that the Normalizer sees them.

### Requirement 2: Hook script behavior

**User Story:** As a user, I want the hook to follow Kiro's hook contract, so that a block stops the tool call.

#### Acceptance Criteria

1. WHEN Kiro starts the Write_Guard, THE Write_Guard SHALL read the event JSON from stdin and use `tool_input.path`, `file_path`, or `filePath`.
2. WHEN the decision is allow, THE Write_Guard SHALL exit with code 0.
3. WHEN the decision is block, THE Write_Guard SHALL print the reason to stderr and exit with code 2.
4. IF the Write_Guard throws or stdin does not close within 5 seconds, THEN THE Write_Guard SHALL exit with code 2.
5. WHEN `tool_name` starts with `mcp_`, THE Write_Guard SHALL exit with code 0 without a check.
6. THE Write_Guard SHALL start the Check_Command with `process.execPath`, an argument array, `shell: false`, and stdin set to `'ignore'`.
7. THE Write_Guard SHALL find the repo root from `import.meta.url` and use Node built-ins only.
8. THE Write_Guard SHALL state in every block message that it guards the write tool only.

### Requirement 3: Hook file

**User Story:** As a maintainer, I want a hook file that matches Kiro's schema, so that Kiro loads it.

#### Acceptance Criteria

1. THE Hook_File SHALL have `version` `"v1"`, trigger `PreToolUse`, matcher `write`, and command `node scripts/hooks/guard-write.mjs`.
2. THE Hook_File SHALL set `enabled` to `false` until the user enables it.
3. THE Hook_File and the docs SHALL state that shell is not guarded.
4. THE Hook_File matcher SHALL not match the strings `shell` or `execute_bash`.

### Requirement 4: Verification record

**User Story:** As a maintainer, I want the verified Kiro facts and the open questions written down, so that later changes start from evidence.

#### Acceptance Criteria

1. THE design SHALL record the hook schema, matcher forms, stdin fields, exit-code behavior, and Power manifest format with source links.
2. THE Checklist SHALL list each unverified item (write tool name and path field, `${VAR}` in `args`) as a step with the expected result.

### Requirement 5: Kiro Power

**User Story:** As a Kiro user, I want to import UnInvited as a Power, so that setup is guided.

#### Acceptance Criteria

1. THE Power SHALL contain `plugin.json` with `$schema`, kebab-case `name`, semver `version`, `description`, `author.name`, `keywords`, and `license`.
2. THE Power SHALL contain `mcp.json` with one stdio server `uninvited` whose command is `node` and whose token comes from `${UNINVITED_TOKEN}`.
3. THE Power SHALL contain `skills/uninvited-setup/SKILL.md` with frontmatter `name` equal to the folder name and a `description`, and steps for build, approve, invite, and restart.
4. THE Power files SHALL contain no token, private key, or absolute user path.

### Requirement 6: `uninvited init`

**User Story:** As a new user, I want one command to create a starter config and show the MCP entry, so that I can paste it into Kiro.

#### Acceptance Criteria

1. WHEN the config file does not exist, THE Init_Command SHALL write the starter config that `parseConfig` accepts and exit with code 0.
2. IF the config file exists and `--force` is absent, THEN THE Init_Command SHALL leave the file unchanged, print one stderr line that names `--force`, and exit with code 2.
3. WHERE `--force` is given, THE Init_Command SHALL replace an existing config file.
4. WHEN init succeeds, THE Init_Command SHALL print the MCP_Entry as JSON on stdout and the explanation on stderr.
5. THE Init_Command SHALL write no file under `.kiro/settings/`.
6. THE Init_Command SHALL create no key and print only a placeholder for the token.
7. IF an option is unknown, repeated, or missing its value, THEN THE Init_Command SHALL write nothing and exit with code 2.
8. THE `--config` path in the MCP_Entry SHALL be absolute with forward slashes.

### Requirement 7: Demo flow and docs

**User Story:** As a judge or user, I want a short documented flow I can run in Kiro, so that I can see both checks work.

#### Acceptance Criteria

1. THE README "Use with Kiro" section SHALL list: build, `init` (or the existing config), approve `crypt` and `mail`, `invite --tools crypt__read_file --prefix /case/42/ --expires 1d`, the token in `UNINVITED_TOKEN` in the `mcp.json` `env`, restart MCP, and how to enable the write hook.
2. THE `docs/kiro-demo.md` file SHALL hold the demo steps and the Checklist, including the changeling swap ("Not who you invited") and a denied `mail__send_export` call.
3. THE `tech.md` steering file SHALL list the new files, the `init` command, and the verified hook facts.
4. THE docs SHALL state that agents cannot write `.kiro/settings/` and that the user pastes the entry by hand.
