# Requirements Document

## Introduction

This spec lets a Kiro spec task run under an Invitation (Biscuit token) narrowed to that task. A start hook mints a `kiro__write` token from the paths the task text names, the existing write guard enforces it, and an end hook revokes it. The design is in `design.md`. Shell is not guarded (security invariant 9): a shell command can write any file the guard blocks. Out of scope: MCP tool calls (the gateway covers them), parallel task isolation, and changes to the authority package.

## Glossary

- **Scope_Deriver**: the function `deriveTaskScope` in `packages/gateway/src/task-scope.ts`.
- **Task_Scope**: the sorted set of resource prefixes (each starting and ending with `/`) that Scope_Deriver returns for one task.
- **Task_Block**: the checkbox line of a task and the lines below it, up to the next checkbox line at the same or a lower indent in `tasks.md`.
- **Protected_Path**: `/.kiro/settings/`, `/.git/`, or `/.uninvited/`, and everything under them.
- **Task_Token**: an Invitation for tool `kiro__write` with the Task_Scope as resource prefixes, saved in `.uninvited/task-token`.
- **Task_State**: the file `.uninvited/task-state.json`, which holds a status and no token text.
- **Task_Scope_Command**: `uninvited task-scope <tasks.md> <taskId>`.
- **Task_Start_Command**: `uninvited task-start <tasks.md> <taskId>`.
- **Task_End_Command**: `uninvited task-end`.
- **Check_Command**: `uninvited check <token> <alias__tool> <path>`.
- **Start_Hook**: `scripts/hooks/task-start.mjs`, run by the `PreTaskExec` hook file.
- **End_Hook**: `scripts/hooks/task-end.mjs`, run by the `PostTaskExec` hook file.
- **Task_Locator**: the function `locateTask` in `scripts/hooks/task-hook-lib.mjs`.
- **Write_Guard**: `scripts/hooks/guard-write.mjs`.
- **Guard_Lib**: `scripts/hooks/guard-write-lib.mjs`.
- **Workspace_Override**: the option `--workspace-wide` of Task_Start_Command.
- **Authority**, **Invitation**, **Resource**, **Normalizer**: as defined in the authority and kiro-integration specs.

## Requirements

### Requirement 1: Derive the scope from the task text

**User Story:** As a user, I want the paths a task names turned into a write scope, so that the agent writes only where the task says.

#### Acceptance Criteria

1. WHEN Scope_Deriver receives a `tasks.md` text and a task id, THE Scope_Deriver SHALL read only the Task_Block of that task.
2. THE Scope_Deriver SHALL take each backticked token in the Task_Block that looks like a relative path as a candidate.
3. THE Scope_Deriver SHALL take each item of a `_Files:_` line in the Task_Block as a candidate, whether backticked or a bare comma-separated item.
4. THE Scope_Deriver SHALL convert backslashes to `/`, strip a leading `./`, and reject a candidate that is absolute, has a drive letter, has a `.` or `..` segment, has an empty segment, or contains `%`, `:`, a control character, or more than 1024 characters.
5. THE Scope_Deriver SHALL turn a directory candidate into a prefix with a trailing `/`, turn a file candidate into the prefix of its parent directory, drop prefixes covered by a shorter prefix, sort the rest, and keep at most 16.
6. IF the Task_Block yields no prefix, THEN THE Scope_Deriver SHALL use the candidates from spec-level `_Packages:_` lines, which are lines outside every Task_Block.
7. WHEN the Task_Scope is not empty, THE Scope_Deriver SHALL add the prefix `/docs/kiro-journal/`.
8. FOR ALL task texts and task ids, THE Scope_Deriver SHALL return equal results on repeated calls.

### Requirement 2: Bound the scope

**User Story:** As a user, I want the scope never to reach beyond the workspace or into protected folders, so that a task text cannot widen its own authority.

#### Acceptance Criteria

1. THE Scope_Deriver SHALL return only prefixes that the Normalizer accepts as prefixes and that differ from `/`.
2. IF a candidate equals or lies under a Protected_Path, THEN THE Scope_Deriver SHALL reject it and report the reason `protected`, comparing in lowercase.
3. IF a candidate is an ancestor of a Protected_Path, THEN THE Scope_Deriver SHALL reject it and report the reason `covers_protected`.
4. IF a file candidate sits in the workspace root, THEN THE Scope_Deriver SHALL reject it and report the reason `root_file`.

### Requirement 3: Review the scope without minting

**User Story:** As a user, I want to see the derived scope before a task runs, so that I can fix the task text first.

#### Acceptance Criteria

1. WHEN the Task_Scope_Command runs, THE Task_Scope_Command SHALL print the prefixes, the source (`task`, `packages`, or `none`), and each rejected candidate with its reason.
2. THE Task_Scope_Command SHALL read no key, write no file, and mint no token.
3. WHERE `--json` is given, THE Task_Scope_Command SHALL print the same data as one JSON object.
4. THE Task_Scope_Command SHALL exit 0 for a non-empty scope, 1 for an empty scope, and 2 for an unreadable file, an unknown task id, or a bad option.

### Requirement 4: Mint the task invitation

**User Story:** As a user, I want a short-lived, call-limited token for the task, so that a stolen or runaway task has little reach.

#### Acceptance Criteria

1. WHEN the Task_Start_Command runs with a non-empty Task_Scope, THE Task_Start_Command SHALL mint a Task_Token for tool `kiro__write` with the Task_Scope as resource prefixes.
2. THE Task_Start_Command SHALL set the expiry to `30m` by default and SHALL reject an `--expires` value above `4h` with exit 2.
3. THE Task_Start_Command SHALL set `max-calls` to 100 by default, SHALL reject a value above 1000 with exit 2, and SHALL NOT set `once`.
4. THE Task_Start_Command SHALL save the token in `.uninvited/task-token` readable by the current user only, and IF the restriction fails, THEN THE Task_Start_Command SHALL delete the file and exit 3.
5. THE Task_Start_Command SHALL write Task_State with status `active`, the task id, the prefixes, and the expiry, and SHALL print a scope summary with no token text.
6. IF the Task_Scope is empty, THEN THE Task_Start_Command SHALL write Task_State with status `empty`, write no Task_Token, print how to widen the scope, and exit 1.
7. WHERE the Workspace_Override is given, THE Task_Start_Command SHALL mint the Task_Token with the single prefix `/`.
8. WHEN the Task_Start_Command starts and Task_State has status `active`, THE Task_Start_Command SHALL revoke the previous Task_Token before it mints a new one.

### Requirement 5: Revoke the task invitation

**User Story:** As a user, I want the token to die when the task ends, so that nothing keeps write access afterward.

#### Acceptance Criteria

1. WHEN the Task_End_Command runs, THE Task_End_Command SHALL revoke the last block id of the Task_Token, delete `.uninvited/task-token`, and set Task_State to `ended`.
2. WHEN a Task_Token has been revoked, THE Check_Command with `--config` SHALL print `DENY revoked` for it, and a Task_Token minted for another task SHALL stay valid.
3. IF no Task_Token exists, THEN THE Task_End_Command SHALL print `no active task` and exit 0.

### Requirement 6: Hook behavior

**User Story:** As a user, I want hooks that follow Kiro's contract and never leak the token, so that the flow is safe to enable.

#### Acceptance Criteria

1. THE Task_Locator SHALL try, in order, the task fields of the event, the environment variable `UNINVITED_TASK` as `<tasks.md path>#<taskId>`, and the single leaf task marked `- [-]` in `.kiro/specs/*/tasks.md`, and SHALL return no result when none or several match.
2. IF the Task_Locator returns no result, THEN THE Start_Hook SHALL set Task_State to `unlocated`.
3. THE Start_Hook SHALL exit 0, print the scope summary or the failure reason on stdout, and print no token text.
4. WHEN the End_Hook runs, THE End_Hook SHALL run the Task_End_Command and exit 0.
5. THE Start_Hook and End_Hook SHALL use Node built-ins only, start children with `process.execPath`, an argument array, `shell: false`, and stdin set to `'ignore'`, and find the repo root from `import.meta.url`.
6. THE hook files `.kiro/hooks/uninvited-task-start.json` and `uninvited-task-end.json` SHALL use the triggers `PreTaskExec` and `PostTaskExec`, the commands `node scripts/hooks/task-start.mjs` and `node scripts/hooks/task-end.mjs`, and `enabled` set to `false`.

### Requirement 7: Guard enforcement

**User Story:** As a user, I want the write guard to enforce the task token, so that the agent can write only inside the task's paths.

#### Acceptance Criteria

1. WHEN Task_State has status `active`, THE Write_Guard SHALL use the Task_Token and allow a write only if the Check_Command for tool `kiro__write` with `--config` and `--spend` prints `ALLOW` with exit 0.
2. IF the Resource equals or lies under a Protected_Path, THEN THE Guard_Lib SHALL block the write whatever token exists.
3. IF Task_State has status `empty`, `unlocated`, or `error`, or cannot be read, THEN THE Write_Guard SHALL block every write and name `task-scope`, the task text, and the Workspace_Override as ways to widen.
4. IF the Check_Command reports a revoked token, an exhausted budget, a store error, or a failure, THEN THE Write_Guard SHALL block the write.
5. THE Write_Guard SHALL keep every block message free of token text and SHALL end it with the statement that the guard covers the write tool only, not shell.

### Requirement 8: Spend the budget in the guard

**User Story:** As a user, I want each allowed write to count against the task's call limit, so that the limit holds.

#### Acceptance Criteria

1. WHERE `--spend` is given, WHEN the Check_Command decides ALLOW, THE Check_Command SHALL charge every block of the token that declares a budget.
2. IF a charge exceeds a declared budget, THEN THE Check_Command SHALL print `DENY budget` and exit 1.
3. IF the usage store fails, THEN THE Check_Command SHALL exit 3 and print no ALLOW.
4. WITHOUT `--spend`, THE Check_Command SHALL keep its existing output and exit codes.

### Requirement 9: Documentation and manual verification

**User Story:** As a maintainer, I want the unverified Kiro behavior listed as manual steps, so that nobody assumes it works.

#### Acceptance Criteria

1. THE README SHALL describe enabling the three hooks, reviewing the scope with the Task_Scope_Command, the Workspace_Override, and that shell is not guarded.
2. THE `docs/kiro-demo.md` Checklist SHALL list each unverified item of the design as a step with an expected result.
3. THE `.kiro/steering/tech.md` layout and command lists SHALL name the new files and commands.
4. THE README, the Checklist, and the journal entries SHALL contain no token text.
