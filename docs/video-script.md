# UnInvited video script

Target: a YouTube video under three minutes (Devpost limit). Spoken lines marked `TODO(author):` need your own voice; the other lines state facts from the README. Record at 1080p with a large terminal font.

## Timed segments

| # | Seconds | Shot | On screen | Spoken (facts from the README) |
|---|---|---|---|---|
| 1 | 10 | Hook | Title card, then the live site | UnInvited is an MCP security gateway. It blocks a tool call if the tool changed since you approved it, or if the caller's invitation doesn't cover the call. TODO(author): your opening line. |
| 2 | 30 | Live dashboard | `https://uninvited.onrender.com`, scenario `legit-delegation`, then `escalation-attempt` | The agents here are scripted. The gateway, the Biscuit invitations, and the demo servers are the real code. Each denial shows its reason. |
| 3 | 35 | Local console | `uninvited ui`: Tools tab (approve server identity, approve a tool), Invitations tab (create one for `crypt__read_file` on `/case/42/`) | The console runs on 127.0.0.1 and manages your own config. The invitation text is shown once. TODO(author): why you built it. |
| 4 | 30 | Changeling swap blocked | Terminal or Kiro: tool description changes after approval, call is blocked with "Not who you invited" | The server changed its tool description after approval. The fingerprint no longer matches `uninvited.lock`, so the call is denied. |
| 5 | 25 | Narrowed invitation denied | Terminal: `narrow`, then `check` prints `DENY logic` | An agent can narrow an invitation but never widen it. The narrowed token no longer covers the folder, so the call is denied. |
| 6 | 25 | Kiro calls a tool | Kiro chat: allowed `crypt__read_file` call, then a denied `mail__send_export` | The gateway runs as an MCP server in Kiro. A tool that is approved but outside the invitation is still denied. TODO(author): what building this with Kiro was like. |
| 7 | 10 | Close | Repo URL card | Open source, MIT licensed. TODO(author): closing line and repo URL. |

**Sum: 10 + 30 + 35 + 30 + 25 + 25 + 10 = 165 seconds (2:45), under the 170-second limit (2:50).** If you add a second take of a shot, cut time elsewhere and keep the sum at 170 or less.

## Before recording

Run from the repo root `d:\Kiroween` in PowerShell 7. Verified against the current CLI on 2026-11-27 (see "Verified" below).

### 1. Build

```powershell
Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
pnpm install
pnpm -r build
pnpm --filter @uninvited/dashboard build:console
```

### 2. Recording workspace (keeps the repo root lockfile untouched)

This writes a config into a temp folder with absolute paths, so `approve` and `invite` leave nothing in the repo. Keys go to a temp key directory.

```powershell
$r = (Get-Location).Path
$d = Join-Path $env:TEMP 'uninv-video'
New-Item -ItemType Directory -Force $d | Out-Null
function New-RecConfig($name, $lock) {
  $c = Get-Content uninvited.config.json -Raw | ConvertFrom-Json
  $c.lockfile = $lock; $c.auditLog = "$name-audit.jsonl"
  foreach ($s in $c.servers) {
    $s.identityDir = Join-Path $r $s.identityDir; $s.cwd = $r
    $s.args = @($s.args | ForEach-Object { Join-Path $r $_ })
    if ($s.env) { $s.env.CRYPT_FILES_DIR = Join-Path $r $s.env.CRYPT_FILES_DIR }
  }
  $c | ConvertTo-Json -Depth 10 | Set-Content "$d\$name.config.json"
}
New-RecConfig 'cli' 'cli.lock'          # shots 4, 5, 6: already approved
New-RecConfig 'console' 'console.lock'  # shot 3: nothing approved yet
$u = 'packages/gateway/bin/uninvited.mjs'
$k = "$d\keys"
```

### 3. Approve and mint (CLI config)

```powershell
node $u approve crypt --config "$d\cli.config.json"
node $u approve mail --config "$d\cli.config.json"
$token = node $u invite --tools crypt__read_file --prefix /case/42/ --expires 1d --key-dir $k
node $u check $token crypt__read_file /case/42/notes.md --config "$d\cli.config.json" --key-dir $k   # ALLOW blocks=0
node $u check $token mail__send_export /case/42/notes.md --config "$d\cli.config.json" --key-dir $k  # DENY logic
```

Shot 5 (narrowed invitation denied):

```powershell
$narrow = node $u narrow $token --prefix /case/42/public/ --expires 30m --key-dir $k
node $u check $narrow crypt__read_file /case/42/notes.md --config "$d\cli.config.json" --key-dir $k  # DENY logic blocks=1
```

Each command also prints `biscuit-wasm loading` and a Node `ExperimentalWarning` on stderr. Both are harmless; clear the screen or crop them out. Do not show `$token` on screen: it is a bearer token.

### 4. Console (shot 3)

```powershell
node $u ui --config "$d\console.config.json"
```

It prints one stdout line with the address and a one-time URL ending in `#secret=...`. Open that URL in the browser yourself. The secret works once, so do not reload the first load before recording; if you lose it, restart the command. Never show or paste the secret: crop the terminal or record only the browser. In the Tools tab, approve the server identity first, then the tool. Stop it with Ctrl+C afterwards.

### 5. Live dashboard (shot 2)

Open `https://uninvited.onrender.com` a few minutes early. The free instance may take a minute to wake. Local alternative: `pnpm --filter @uninvited/dashboard build`, `pnpm --filter @uninvited/dashboard-server build`, `pnpm --filter @uninvited/dashboard-server start`, then open `http://127.0.0.1:8080`.

### 6. Kiro setup (shots 4 and 6)

Follow "Use with Kiro" in the README and `docs/kiro-demo.md`: paste the `mcp.json` entry yourself, put the invitation in `UNINVITED_TOKEN`, and restart MCP. Use `uninvited.config.json` from the repo for this shot only if you accept `approve` writing the root `uninvited.lock` (it is git-ignored); otherwise point `--config` in the `mcp.json` args at `$d\cli.config.json` (absolute path).

### 7. Cleanup after recording

```powershell
Remove-Item -Recurse -Force "$env:TEMP\uninv-video"
git status --short   # expect no new files from this recording
```

## Which steps depend on unconfirmed Kiro checklist items

`docs/kiro-demo.md` lists nine checklist items that were not verified from documentation. These shots depend on them. Tick them in Kiro before recording, or use the fallback.

| Shot | Depends on checklist item | If unconfirmed, use this fallback |
|---|---|---|
| 6 Kiro calls a tool | 5 (`${VAR}` in `args`), 6 (Power import and the prefixed server name), 7 (tools visible and callable under the prefix) | Paste the `mcp.json` entry with absolute paths in `args` and no `${VAR}`; skip the Power import and use the plain entry from the README. If Kiro still shows no tools, record the CLI equivalent: `node $u check $token crypt__read_file /case/42/notes.md ...` (ALLOW) then the `mail__send_export` check (DENY), and say the gateway also runs in Kiro. |
| 4 Changeling swap in Kiro | 8 (demo steps 2 and 3 behave as expected), and 7 | Record `pnpm scenario changeling-swap` in the terminal, or the `changeling-swap` scenario in the live dashboard. Both use the real gateway with a scripted agent and show "Not who you invited". |
| 6 (optional write-hook cut-away, not in the timing) | 1 to 4 (hook listed, event fields, matcher scope, block message reaches the agent) | Leave it out. The hook ships disabled and the script does not rely on it. |
| 6 (setup) | 9 (`init` and agents do not edit `.kiro/settings/mcp.json`) | Paste the entry by hand off-camera. |

Shots 2, 3, and 5 use no Kiro features and do not depend on the checklist.

## Verified

On 2026-11-27 in `d:\Kiroween`, with `NODE_ENV` unset: `pnpm -r build` and `build:console` exited 0. `approve crypt` and `approve mail` printed `approved ...`. `invite` exited 0 and printed a token (344 characters, not recorded here). `check` printed `ALLOW blocks=0` for `/case/42/notes.md`, `DENY logic` for `mail__send_export`, and `DENY logic blocks=1` for the narrowed token. `ui` printed one listening line with a `#secret=` URL; the process was then killed and the secret was not recorded. `ui --bogus` exits 2. `invite` and `narrow` take `--key-dir` but not `--config`; `check` takes both. `identityDir` resolves against the config's folder, and server commands run from `cwd`, which is why the temp config uses absolute paths.
