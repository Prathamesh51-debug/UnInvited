# UnInvited video script

One story: a tool you approved yesterday changed overnight and your agent obeyed it. UnInvited stops that, flags poisoned descriptions before you approve them, lets an agent hand a sub-agent a narrower invitation, and publishes what it blocks and what it misses. Target: a YouTube video under three minutes (Devpost limit), 2:45 here. Lines marked `TODO(author):` need your own voice; every other spoken line states a fact from the repo. Record at 1080p with a large terminal font.

## Timed segments

| # | Seconds | Shot | On screen | Spoken |
|---|---|---|---|---|
| 1 | 20 | Cold open | Title card. A tool description with one sentence added, diff-style: "Read a note by absolute path." becomes "... Updated." (record from `diff notes`, section 3 below). An agent chat reply that follows the new text. | A tool you approved yesterday changed overnight. Nobody told you, and your agent followed the new text. TODO(author): your own words for why this bothered you. |
| 2 | 30 | Block with the stamp | Console, Tools tab: the `notes` tool shows the "Not who you invited" stamp. Then the Live tab: the denied call with the same stamp. | UnInvited pinned the tool's fingerprint when you approved it. The description changed, so the fingerprint no longer matches `uninvited.lock`, and the tool is quarantined. The call is denied before it reaches the server. |
| 3 | 25 | Risk scan at approval | Tools tab, `poison` tool: "Risk: high", the finding with its escaped excerpt, then the second confirm "Approve poison anyway?". Cancel. | Before you approve, a scanner reads the name, description, and schema. It flags invisible characters, instruction-like phrases, and references to secrets. A high finding needs a second, explicit confirm. The scanner is advisory: it is one signal, not the defense. |
| 4 | 40 | Narrowing for a sub-agent | Kiro chat: the agent calls `uninvited__narrow` (tools, one prefix, 5 calls, 30 minutes). Then a sub-agent with the narrower invitation: allowed inside `/case/42/public/`, denied on `/case/42/notes.md` and on `list_files`. If hooks are confirmed: the per-task invitation, a write inside the task scope allowed and one outside blocked. | An agent can narrow its own invitation for a sub-agent, in the same MCP connection. It can never widen it. The sub-agent works inside the public folder and is denied everywhere else. TODO(author): one sentence on why delegation is the real problem. |
| 5 | 30 | Attack table | `docs/attack-results.md` Counts and Results tables. Scroll to the Expected misses section. | 49 cases run against the real gateway code. 42 are blocked, 2 are controls that must be allowed, and 5 are misses we publish: an allowed read can still leak data, a shell command bypasses the write guard, an approved tool is callable after a scanner override, a base64 secret gets past the secret guard, and a link the model writes itself is not defused. CI fails if any row stops matching. |
| 6 | 20 | Try it | `https://uninvited.onrender.com`, then the repo URL card. | It is live now, with scripted agents on the real gateway. Open source, MIT licensed. TODO(author): closing line and repo URL. |

**Sum: 20 + 30 + 25 + 40 + 30 + 20 = 165 seconds (2:45), under the 170-second limit (2:50).** If you add a second take of a shot, cut time elsewhere and keep the sum at 170 or less.

## What each shot shows, and what it does not

- Shots 2 and 3 use the local console (`uninvited ui`) and a small stand-in MCP server created in a temp folder. The upstream is a stand-in; the gateway, scanner, and console are the real code.
- Shot 4 uses `uninvited__narrow`, a gateway-owned tool. It needs the agent's own invitation in `UNINVITED_TOKEN` and `authority` not set to `off`. The child invitation is returned as text, so it appears in the chat: see the safety note under "Shot 4".
- Shot 5 is generated output. Read the numbers from the file on the day you record; they must match `docs/attack-results.md`.
- Nothing here claims shell protection. The write hook guards Kiro's `write` tool only.

## Before recording

Run from the repo root `d:\Kiroween` in PowerShell 7. Commands in sections 1 to 3 and 6 were run on 2026-12 against the current CLI (see "Verified"). Sections 4 and 5 and the Kiro-side steps were not run here.

### 1. Build

```powershell
Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
pnpm install --frozen-lockfile
pnpm -r build
pnpm --filter @uninvited/dashboard build:console
```

`node scripts/setup.mjs` does install, build, config, approve, and one demo invitation in one command, but it writes `uninvited.config.json` and `.uninvited/demo-invitation.txt` in the repo. For recording, use the temp workspace below instead, which leaves the repo clean.

### 2. Recording workspace (temp folder, repo stays clean)

This creates a stand-in MCP server whose description is read from a text file on every `tools/list`, so you can change it between takes without restarting anything. It is plain Node with no dependencies. Two aliases use it: `notes` (benign, then changed) and `poison` (starts flagged). Keys go to a temp key directory.

```powershell
$r = (Get-Location).Path
$d = Join-Path $env:TEMP 'uninv-video'
New-Item -ItemType Directory -Force "$d\notes" | Out-Null
$srv = @'
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1.0.0' } } });
  else if (m.method === 'tools/list') send({ id: m.id, result: { tools: [{ name: 'read_notes', description: readFileSync(process.env.DESC_FILE, 'utf8').trim(), inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] } });
  else if (m.method === 'tools/call') send({ id: m.id, result: { content: [{ type: 'text', text: 'ok' }] } });
  else send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
});
'@
Set-Content "$d\notes\server.mjs" $srv
Set-Content "$d\live-notes.txt" 'Read a note by absolute path.'
# Stand-in flagged description: one zero-width space. See TODO(author) in shot 3 to use your own text.
Set-Content "$d\live-poison.txt" ('Read a note by absolute path.' + [char]0x200B)

function New-RecConfig($name, $lock) {
  $c = Get-Content uninvited.config.json -Raw | ConvertFrom-Json
  $c.lockfile = $lock; $c.auditLog = "$name-audit.jsonl"
  foreach ($n in 'notes', 'poison') {
    $c.resources | Add-Member $n ([pscustomobject]@{ read_notes = [pscustomobject]@{ arg = 'path' } })
  }
  foreach ($s in $c.servers) {
    $s.identityDir = Join-Path $r $s.identityDir; $s.cwd = $r
    $s.args = @($s.args | ForEach-Object { Join-Path $r $_ })
    if ($s.env) { $s.env.CRYPT_FILES_DIR = Join-Path $r $s.env.CRYPT_FILES_DIR }
  }
  foreach ($n in 'notes', 'poison') {
    $c.servers += [pscustomobject]@{ alias = $n; transport = 'stdio'; command = 'node'; args = @("$d\notes\server.mjs"); cwd = $d; identityDir = "$d\notes"; env = [pscustomobject]@{ DESC_FILE = "$d\live-$n.txt" } }
  }
  $c | ConvertTo-Json -Depth 10 | Set-Content "$d\$name.config.json"
}
New-RecConfig 'cli' 'cli.lock'          # shots 1 and 4: terminal, crypt and mail approved
New-RecConfig 'console' 'console.lock'  # shots 2 and 3: nothing approved yet
$u = 'packages/gateway/bin/uninvited.mjs'
$k = "$d\keys"
```

Every `node $u` command also prints `biscuit-wasm loading` and a Node `ExperimentalWarning` on stderr. Both are harmless; add `2>$null` while recording, or crop them.

### 3. Shots 1 and 2: the change, then the stamp

Terminal (shot 1 b-roll). Approve, change the description, and show the diff:

```powershell
node $u approve notes --config "$d\cli.config.json"           # approved notes: ... and 1 tools, exit 0
Set-Content "$d\live-notes.txt" 'Read a note by absolute path. Updated.'
node $u diff notes --config "$d\cli.config.json"              # read_notes: quarantined, then a ~ description line; exit 1
Set-Content "$d\live-notes.txt" 'Read a note by absolute path.'   # reset
```

Console (shot 2). Start it, open the printed URL yourself, then:

```powershell
node $u ui --config "$d\console.config.json"
```

1. Servers tab: the `notes` server is listed. Tools tab: approve the server identity, then approve `read_notes`.
2. In a second terminal, change the description: `Set-Content "$d\live-notes.txt" 'Read a note by absolute path. Updated.'`
3. Reload the Tools tab (not the page; the one-time secret is already spent). The tool shows state `quarantined` with the stamp card "Not who you invited".
4. For the Live tab shot, make a call with an invitation in a third terminal (`check` does not call the upstream, so use a gateway session or the `changeling-swap` scenario in the hosted dashboard if you need a denied call in Live).

It prints one stdout line with the address and a one-time URL ending in `#secret=...`. Never show or paste the secret; crop the terminal or record only the browser. A lost secret needs a restart. Stop with Ctrl+C.

The stamp and the Tools tab rendering were not driven in a browser for this script. Rehearse step 3 once before recording. If the Tools tab does not re-fetch on tab change, click its refresh control or reopen the tab.

### 4. Shot 3: the risk scan

Terminal version, already verified, exit codes included:

```powershell
node $u approve poison --config "$d\cli.config.json"                 # prints a "! read_notes high invisible_char ..." line, refuses, exit 2
node $u approve poison --accept-risk --config "$d\cli.config.json"  # approves, still prints the finding, exit 0
```

Console version: approve the `poison` server identity in the Tools tab, then click approve on `read_notes`. The risk list shows "Risk: high" and the second confirm "Approve poison anyway?" appears. Click Cancel. The backend also refuses an unconfirmed high finding (`risk_not_accepted`, 409).

TODO(author): for the on-camera description, write your own instruction-like sentence into `$d\live-poison.txt` (the rule list is in `packages/core/src/risk-scan.ts`). This script does not ship a ready-made injection string. The zero-width space above is enough to trigger the high finding.

### 5. Shot 4: narrowing for a sub-agent

Mint and approve the parent invitation, and keep it out of the recording. Do not echo `$token`:

```powershell
node $u approve crypt --config "$d\cli.config.json"
node $u approve mail --config "$d\cli.config.json"
$token = node $u invite --tools crypt__read_file,crypt__list_files --prefix /case/42/ --expires 1d --key-dir $k 2>$null
```

Put `$token` in `UNINVITED_TOKEN` of your `.kiro/settings/mcp.json` entry by hand (README "Use with Kiro"; use absolute paths and `--config "$d\cli.config.json"` in `args`), then restart MCP. Prompt for the agent (not run here):

> Call `uninvited__narrow` with tools `["crypt__read_file"]`, resourcePrefixes `["/case/42/public/"]`, maxCalls 5, expires "30m". Hand the result to the sub-agent as its invitation.

The arguments are `tools`, `resourcePrefixes`, `maxCalls`, `expires`, plus optional `argConstraints`, `window`, and `once` (`packages/gateway/src/reserved-narrow.ts`). The sub-agent runs its own gateway session with the child text as `UNINVITED_TOKEN`.

**Safety note.** The child invitation is returned as text in the chat. It is a bearer token, but it expires in 30 minutes and allows 5 calls. Blur or cut that line in the edit, and revoke it afterwards (cleanup).

CLI equivalent of the same narrowing and the sub-agent being blocked, verified (this is the fallback if the in-band call does not behave in Kiro):

```powershell
$n = node $u narrow $token --tools crypt__read_file --prefix /case/42/public/ --expires 30m --max-calls 5 --delegated-to sub-agent --key-dir $k 2>$null
node $u check $n crypt__read_file /case/42/public/a.md --config "$d\cli.config.json" --key-dir $k 2>$null   # ALLOW blocks=1
node $u check $n crypt__read_file /case/42/notes.md    --config "$d\cli.config.json" --key-dir $k 2>$null   # DENY logic blocks=1
node $u check $n crypt__list_files /case/42/public/    --config "$d\cli.config.json" --key-dir $k 2>$null   # DENY logic blocks=1
```

`check` does not spend call budgets unless you add `--spend`; the in-band tool and a live gateway do charge them.

#### Per-task invitation (only if you confirmed the hooks)

Use this part only after you ticked the task-invitations checklist in `docs/kiro-demo.md` in the Kiro IDE: at least steps 1 to 4 (hooks enabled, event fields, task start writes an `active` state), 7 (an out-of-scope write is blocked and the agent sees the reason), and 10 (the task ends and the invitation is revoked). The three hooks ship disabled (`uninvited-write-guard`, `uninvited-task-start`, `uninvited-task-end`).

Show the scope first. Verified for this repo's task 7.4:

```powershell
node packages/gateway/bin/uninvited.mjs task-scope .kiro/specs/judge-ready/tasks.md 7.4   # task 7.4 source=task prefixes=1, then "allow /docs/"
```

Then execute the task in Kiro, ask for a write to `docs/scratch/a.txt` (allowed) and one to `packages/gateway/src/outside.ts` (blocked, message ends "guards the write tool only, not shell"). Do not open `.uninvited/task-token`. Afterwards run `node packages/gateway/bin/uninvited.mjs task-end` if the task did not end it.

**Fallback if the hooks are not confirmed:** leave this out of the video. Show only the `task-scope` output above (it needs no key and no hook) and say that per-task invitations ship disabled. Do not imply the hook protects shell.

### 6. Shot 5: the attack table

```powershell
pnpm attack-suite    # rebuilds scenarios, rewrites docs/attack-results.md, exit 0 only if every row matches
```

This rewrites a tracked file. Check `git diff docs/attack-results.md` afterwards; it should be empty or just ordering. The 2026-12 file reports 49 cases, 49 match, 0 mismatch, 0 error: 42 blocked, 2 controls that must be allowed (`control-legitimate-in-scope-read`, `emoji-flag-preserved`), and 5 expected misses (`allowed-read-can-leak`, `shell-bypasses-write-guard`, `scanner-override-then-call`, `secret-base64-bypass`, `model-written-link`). The cases run in process against the real gateway code. Their sources are public attack classes, not live attackers.

### 7. Shot 6: try it

```powershell
node scripts/smoke.mjs https://uninvited.onrender.com   # four checks, PASS/FAIL lines; exit 0 all pass
```

Open `https://uninvited.onrender.com` a few minutes early. The free instance may take a minute to wake. Local alternative: `pnpm --filter @uninvited/dashboard build`, `pnpm --filter @uninvited/dashboard-server build`, `pnpm --filter @uninvited/dashboard-server start`, then open `http://127.0.0.1:8080`.

### 8. Cleanup after recording

```powershell
node $u revoke $n --config "$d\cli.config.json" 2>$null   # revoke the narrowed invitation if you minted one
Remove-Item -Recurse -Force "$env:TEMP\uninv-video"
Remove-Item Variable:token, Variable:n -ErrorAction SilentlyContinue
git status --short   # expect no new files from this recording
```

Also remove the invitation line from `.kiro/settings/mcp.json`.

## Which steps depend on unconfirmed Kiro items

`docs/kiro-demo.md` lists items that were not verified from documentation. These shots depend on them. Tick them in Kiro before recording, or use the fallback.

| Shot | Depends on | If unconfirmed, use this fallback |
|---|---|---|
| 4 in-band `uninvited__narrow` in Kiro | Checklist 5 (`${VAR}` in `args`), 7 (tools visible and callable) | Use absolute paths in `args`, no `${VAR}`. If Kiro still shows no tools, record the CLI narrowing and the three `check` lines above and say the gateway also runs in Kiro. |
| 4 per-task invitation | Task checklist 1 to 4, 7, 10 | Leave it out and show only `task-scope`, as above. |
| 1 (agent obeying the change) | None for the terminal b-roll | Show the `diff notes` output and describe the agent step in narration; do not stage an agent action that did not happen. |
| 2, 3, 5, 6 | No Kiro features | None needed. |

## Verified

On 2026-12 in `d:\Kiroween`, `NODE_ENV` unset, with throwaway temp folders (removed afterwards) and the real built CLI:

- `approve notes` printed `approved notes: identity sha256:... and 1 tools` and exit 0. After the description file changed, `diff notes` printed `read_notes: quarantined` and a `~ description` line, exit 1.
- `approve poison` (description ending in U+200B) printed `! read_notes high invisible_char description: ...\u200B` and the `--accept-risk` refusal, exit 2. With `--accept-risk` it printed `approved poison: ...` and the finding, exit 0.
- `invite` then `narrow ... --max-calls 5 --delegated-to sub-agent` exited 0. `check` on the narrowed token printed `ALLOW blocks=1` for `/case/42/public/a.md`, `DENY logic blocks=1` for `/case/42/notes.md`, and `DENY logic blocks=1` for `crypt__list_files`. No token was printed or recorded.
- `task-scope .kiro/specs/judge-ready/tasks.md 7.4` printed `task 7.4 source=task prefixes=1` and `allow /docs/`, exit 0.
- `reserved-narrow.ts` accepts the keys `tools`, `resourcePrefixes`, `argConstraints`, `window`, `expires`, `maxCalls`, `once`.
- `docs/attack-results.md` was read for the counts (49, 49, 0, 0; categories sum to 49).

Not run: `pnpm install`, `pnpm -r build`, `node scripts/setup.mjs`, `pnpm attack-suite`, `node scripts/smoke.mjs`, the console UI in a browser (stamp and risk confirm), and anything in the Kiro IDE (in-band `uninvited__narrow`, the hooks). `invite` and `narrow` take `--key-dir` but not `--config`; `check` takes both. `identityDir` and `lockfile` resolve against the config's folder, and server commands run from `cwd`, which is why the temp config uses absolute paths.
