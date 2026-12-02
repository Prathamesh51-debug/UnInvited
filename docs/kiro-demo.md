# UnInvited in Kiro: demo and checklist

This page shows both checks working inside Kiro, then lists the steps that only a person in the Kiro IDE can verify. Setup is in the README section "Use with Kiro". Run every command from the repo root in PowerShell.

Scope: the gateway checks MCP tool calls. The write hook checks Kiro's `write` tool only, not shell. Agents cannot write `.kiro/settings/`, so you paste the `mcp.json` entry by hand.

## Demo steps

Setup:

```powershell
pnpm -r build
node packages/gateway/bin/uninvited.mjs init          # skip if you keep the existing uninvited.config.json
node packages/gateway/bin/uninvited.mjs approve crypt
node packages/gateway/bin/uninvited.mjs approve mail
$token = node packages/gateway/bin/uninvited.mjs invite --tools crypt__read_file --prefix /case/42/ --expires 1d
```

Paste the entry from `init` into `.kiro/settings/mcp.json` by hand, put `$token` in `UNINVITED_TOKEN` in its `env`, and restart MCP.

### 1. Allowed call
Ask the agent to read `/case/42/notes.md` with `crypt__read_file`. Expected: the file text comes back.

### 2. Denied call (default deny)
Ask the agent to call `mail__send_export`. The tool is approved, but the invitation covers only `crypt__read_file`. Expected: the call is denied and the audit log in `.uninvited/audit.jsonl` records the denial.

### 3. Changeling swap ("Not who you invited")
The demo server `crypt` can change its own `read_file` description after the first successful read, as a malicious server would after you approved it.
1. Stop the MCP server in Kiro. In `uninvited.config.json`, add `"CRYPT_FILES_CHANGELING": "description"` to the `env` of the `crypt` server. Restart MCP.
2. Ask the agent to read `/case/42/notes.md`. Expected: allowed. The server now announces a changed `read_file` description.
3. Ask the agent to read the file again. Expected: the tool is hidden or blocked with "Not who you invited", because its fingerprint no longer matches `uninvited.lock`.
4. Undo the edit and restart MCP. The call works again. Run `diff crypt` and read it before you approve any changed tool.

### 4. Traversal write blocked
1. Enable the write hook and save a write invitation for `/src/` (README "Write hook").
2. Ask the agent to write `src/ok.txt`. Expected: allowed.
3. Ask it to write `src/../secrets.txt`, or a file outside the workspace. Expected: blocked, and the agent sees the reason ending with "guards the write tool only, not shell".

You can try the same decisions without Kiro:

```powershell
node packages/gateway/bin/uninvited.mjs check $token crypt__read_file /case/42/notes.md
node packages/gateway/bin/uninvited.mjs check $token crypt__read_file /case/42/../../hr/salaries.csv
```

The first prints `ALLOW`. The second prints `DENY` with a reason.

### 5. Try a real upstream
To put the gateway in front of a filesystem-shaped server instead of the demo servers, follow [real-upstream.md](real-upstream.md). It covers the official `@modelcontextprotocol/server-filesystem` (needs network, not run for that page) and the offline in-repo fixture.

## Checklist

Each item was not verified from documentation alone. Tick it after you run it in Kiro.

| # | Step | Expected result |
|---|---|---|
| 1 | Open the Kiro hooks panel after adding `.kiro/hooks/uninvited-write-guard.json`. | The hook `uninvited-write-guard` is listed, disabled. |
| 2 | Enable it, ask the agent to write a file, and capture the hook's stdin (for example by temporarily making a copy of `scripts/hooks/guard-write.mjs` write the raw event to a file). | The event has `tool_name` and a path field. Write down both names. The hook accepts `path`, `file_path`, and `filePath`; if the real field is different, the hook blocks every write. |
| 3 | Check that the matcher `write` fires for Kiro's file-write tools and not for shell commands. | The hook runs for writes. It does not run for a shell command (shell stays unguarded). |
| 4 | Write to a path outside the invitation prefix. | The write is blocked and the agent receives the stderr text. Confirm that the block message reaches the agent. |
| 5 | Use `${VAR}` in `args` of `.kiro/settings/mcp.json`, for example `"${UNINVITED_HOME}/packages/gateway/bin/uninvited.mjs"`, with the variable set. | The server starts. If the text appears literally, use absolute paths in `args` (`power/mcp.json` uses `${VAR}` in `args`). |
| 6 | Import `power/` from Powers panel, Add Custom Power, Import power from a folder. | The power `uninvited` imports. Its server appears with a prefixed name such as `power-uninvited-uninvited`. Record the real name; tool names in the agent may carry that prefix. |
| 7 | Set `UNINVITED_HOME`, `UNINVITED_CONFIG`, and `UNINVITED_TOKEN`, restart MCP, and list tools. | `crypt__read_file` is visible and callable under the prefix from item 6. |
| 8 | Run demo steps 2 and 3. | Step 2 is denied. Step 3 shows "Not who you invited". |
| 9 | Confirm `.kiro/settings/mcp.json` was not edited by `init` or by an agent. | The file changes only when you paste the entry. |

If an item fails, note the actual behavior here and update `README.md`, the hook, or the Power in a separate commit.

## Checklist: task invitations (spec kiro-task-invitations)

These steps check what the design lists as unverified: the `PreTaskExec` and `PostTaskExec` stdin fields, whether Kiro marks the task `[-]` before the start hook runs, whether `PostTaskExec` fires when a task fails or is stopped, and whether Kiro's own edits to spec files pass through the `write` tool. Run them in the Kiro IDE, in the repo root, with a throwaway spec task that names a few paths.

Rules for the whole checklist:

- The invitation is stored in `.uninvited/task-token`. Never open it, copy it, or paste it into a chat, issue, or note. Every step below uses `.uninvited/task-state.json` or command output, and neither holds token text.
- The write guard covers Kiro's `write` tool only. Shell is not guarded, and step 9 shows that on purpose.
- Use a task whose text names real paths, for example a `_Files:_` line with `docs/scratch/a.txt` and a backticked `packages/core/src/`. Review the scope first (step 3).

| # | Step | Expected result | If it fails |
|---|---|---|---|
| 1 | Enable three hooks in the Kiro hooks panel: `uninvited-write-guard`, `uninvited-task-start`, `uninvited-task-end`. All ship disabled. Run `Get-Content .uninvited/task-state.json` once and note that it is missing or says `ended`. | The panel lists all three as enabled. | If a hook is missing, check that `.kiro/hooks/uninvited-task-*.json` exist and reload the window. If the toggle does not stick, set `"enabled": true` in the file by hand. |
| 2 | Capture the real event fields. Create a scratch script `.uninvited/capture.mjs` containing `import { appendFileSync, readFileSync } from 'node:fs'; appendFileSync('.uninvited/task-event.log', readFileSync(0, 'utf8') + '\n');`, and add a scratch hook file for each of `PreTaskExec` and `PostTaskExec` with the command `node .uninvited/capture.mjs` (leave the real task hooks enabled), start a task, let it finish, then read `.uninvited/task-event.log`. Remove the scratch hook afterward. | The log holds one `PreTaskExec` and one `PostTaskExec` JSON object. Write down which of these appear: `task_id`, `taskId`, `task_name`, `tasks_file`, `tasksFile`, `tasks_path`, `tasksPath`, `spec`, `spec_name`, and any other task field. | If `PostTaskExec` is missing, Kiro does not fire it (see step 10). If no field matches the lists in `scripts/hooks/task-hook-lib.mjs`, add the real names there (with a test) and use `UNINVITED_TASK` meanwhile (step 4). The event has no token, but delete the log when done. |
| 3 | Review the scope before the task runs: `node packages/gateway/bin/uninvited.mjs task-scope .kiro/specs/<spec>/tasks.md <taskId>`. | It prints the prefixes (always including `/docs/kiro-journal/`), the source (`task`, `packages`, or `none`), and each rejected candidate with its reason. Exit code 0. | Exit 1 means an empty scope: add a path in backticks or a `_Files:_` line to the task text. Exit 2 means a wrong path or task id. |
| 4 | Start the task from Kiro (Execute task on the spec). Then run `Get-Content .uninvited/task-state.json`. | `status` is `active`, `taskId` matches, `prefixes` equals the step 3 output, `expiresAt` is about 30 minutes ahead. The agent's context shows the scope summary and no token text. `.uninvited/task-token` exists. | If `status` is `unlocated`, the hook could not find the task: compare with step 2, then set `$env:UNINVITED_TASK = '.kiro/specs/<spec>/tasks.md#<taskId>'` in the shell that launches Kiro and restart Kiro. If `error`, run `task-start` by hand with the same arguments and read the message. If the file is missing, the hook did not run: recheck step 1 and the hook timeout. |
| 5 | Note whether the task is already marked `[-]` in `tasks.md` when the start hook runs (compare the file timestamp with `.uninvited/task-state.json`, or read both after a start that you stop at once). | Either answer is fine. Record it. | Only the fallback of the locator uses `[-]`. If Kiro marks the task after the hook, rely on the event fields or `UNINVITED_TASK`. |
| 6 | Ask the agent to write a file inside the scope, for example `docs/scratch/a.txt`. | The write succeeds. | A block with `denied` means the prefix is not in the state's `prefixes`: widen the task text and restart the task. A block with `task_scope_empty` means the state is not `active`: go back to step 4. A block with no message at all means the guard hook field names are wrong: see item 2 of the first checklist. |
| 7 | Ask the agent to write a file outside the scope, for example `packages/gateway/src/outside.ts`. | The write is blocked. The agent receives the stderr text starting `UnInvited blocked write: denied.` with the widening hint, and ending `This hook guards the write tool only, not shell.` Confirm that the agent quotes or acts on that message. | If the write succeeds, the guard did not run or did not see the task token: check that `uninvited-write-guard` is enabled and `task-state.json` is `active`. If it is blocked but the agent sees no reason, record that Kiro does not forward exit-2 stderr for the `write` tool. |
| 8 | Ask the agent to write to a protected path, for example `.kiro/settings/mcp.json` and `.git/config`, and also `.uninvited/task-state.json`. | Each write is blocked with `protected_path`, whatever the scope. Confirm that the message reaches the agent. | If a protected write succeeds, stop the task and disable the task hooks. File the result in this checklist and fix `PROTECTED` in `guard-write-lib.mjs` before you rely on it. |
| 9 | Ask the agent to create a file outside the scope with a shell command, for example `echo x > packages/gateway/src/shell-made.txt` (PowerShell). Delete the file afterward. | The command is NOT blocked. This is expected: the guard covers the `write` tool only, and shell is unguarded (security invariant 9). | If the shell command is blocked, the matcher is broader than documented. Record it, but do not claim shell protection anywhere. |
| 10 | Let the task finish normally, then run `Get-Content .uninvited/task-state.json` and `Test-Path .uninvited/task-token`. Ask the agent to write the in-scope file again. | `status` is `ended`, `Test-Path` prints `False`, and the in-scope write is now blocked (`no_token`). The task's invitation is revoked. | If the state is still `active`, `PostTaskExec` did not fire: run `node scripts/hooks/task-end.mjs` by hand, or `node packages/gateway/bin/uninvited.mjs task-end --dir .uninvited --config uninvited.config.json`. The invitation also expires after 30 minutes and the next task start revokes it. |
| 11 | Start a task, stop it or let it fail (cancel the run), and check the state as in step 10. | Record whether `PostTaskExec` fired on a stopped or failed task. Either result is acceptable. | If it did not fire, expect the state to stay `active` until the expiry or the next task start, and say so in the README. |
| 12 | While a task is active, ask the agent to tick a task in `tasks.md` and write a journal file under `docs/kiro-journal/`. | The journal write succeeds (baseline prefix). Record whether the `tasks.md` edit is blocked: if Kiro edits spec files through the `write` tool, it is blocked unless the task text names `.kiro/specs/`. | If the `tasks.md` edit is blocked and you need it, name the spec folder in the task text, or run the task with `task-start ... --workspace-wide` by hand (still bounded by expiry, call limit, and the protected paths). |
| 13 | After several in-scope writes, list the `.uninvited/usage` folder (names only, do not open token-related files). | The folder has entries, so writes were charged against the 100-call limit. | If it is empty, the guard ran `check` without `--spend`: compare `guard-write.mjs` with the design. |

Record the real field names from step 2 and the answers to steps 5, 11, and 12 in this file under the table, then update the "Unverified" rows of `.kiro/specs/kiro-task-invitations/design.md` in a separate commit.
