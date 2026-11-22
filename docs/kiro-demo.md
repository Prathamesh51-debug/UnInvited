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
