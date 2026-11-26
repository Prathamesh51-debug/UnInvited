# Pre-public audit

Run on 2026-11-23 in `d:\Kiroween` before the repository is made public. Nothing was deleted, rewritten, or changed in visibility. Requirements 7.1 to 7.5 of the submission-prep spec.

## 1. Secret scan over full history (7.1)

`node scripts/scan-secrets.mjs` printed `No secrets found in history.` and exited 0. There are no findings, so no rule, commit, or path to list, and no allowlist change was needed.

## 2. Tracked files (7.2)

Searched the 584 files from `git ls-files`.

### Local absolute paths

Matches exist only in these files. All are the development location `d:\Kiroween`, `D:\Program Files\nodejs`, or test assertions. No user profile path (`C:\Users\...`) or `/home/...` appears outside tests that assert its absence.

| File | What it holds |
|---|---|
| `.kiro/steering/tech.md` | `d:\Kiroween`, `D:\Program Files\nodejs\`, and the npm shim folder (written as `$env:APPDATA\npm`) |
| `.kiro/specs/project-foundation/{design,requirements,tasks}.md` | `d:\Kiroween` working directory and the Node install folder |
| `.kiro/specs/kiro-integration/tasks.md` | a test description mentioning a path check |
| `spikes/biscuit/EVIDENCE.md` | command logs showing `D:\Kiroween` and `D:\Kiroween\spikes` |
| `packages/gateway/test/docs.test.ts`, `power.test.ts` | assert docs do not contain `C:\Users` |
| `packages/gateway/test/console/connect.test.ts` | fake `C:\x\...` fixture paths |

Risk is low: the paths reveal a drive letter and project folder, not a user name. `.kiro/` must stay tracked (hackathon rule). The author decides whether to rewrite them.

### Personal data beyond the license name and commit email

- `LICENSE` holds the copyright holder name. The commit author email is the one in git history; it is expected to be public.
- The GitHub account and repository name `Prathamesh51-debug/UnInvited` appear in `.kiro/specs/{authority,dashboard-visuals,gateway-pinning,scenarios-dashboard,tool-identity}/tasks.md` (`gh run list` commands). This is the public repo handle, not private data.
- No phone numbers, home addresses, or other email addresses found in tracked files.

### Binaries and large files

No tracked file is over 1 MiB (checked every path from `git ls-files`). No image, wasm, zip, video, or pdf files are tracked.

## 3. `.gitignore` coverage (7.3)

- `.uninvited/` was already ignored (root keys directory).
- Added `/uninvited.lock`, anchored to the repo root. It is the local pin file `uninvited approve` writes next to `uninvited.config.json` (config default `lockfile: "uninvited.lock"`). It is untracked, holds the pins for this machine's servers, and has no value to other clones, which create their own with `approve`.
- Nothing tracked depends on it: `git ls-files` lists no `uninvited.lock`, and the only references are the config name `uninvited.lock` in `uninvited.config.json`, source defaults, docs, and tests. Tests build their lock files under temp directories (`path.join(dir, 'uninvited.lock')`), and the anchored pattern does not match those. `git check-ignore -v uninvited.lock` now reports the rule.
- Other untracked items seen in `git status`, not touched by this task: `.vscode/` (editor settings; decide whether to track or ignore) and `.kiro/specs/submission-prep/` (should be committed, since `.kiro/` must be tracked).

## 4. License and `.kiro/` (7.4)

- `LICENSE` begins `MIT License` with `Copyright (c) 2026` and the holder name. MIT is confirmed.
- `.kiro/` is tracked (steering, specs, hooks) and is not in `.gitignore`.

## 5. Fresh-clone check

`node scripts/fresh-clone-check.mjs` (full run, default scenario, `FC_NUM_RUNS=100`) was run once on 2026-11-27 on Windows with Node 24. It clones committed files only into a temporary directory. It exited 0 after 1 min 41 s in total. The console secret was not printed.

| Step | Result | Duration |
|---|---|---|
| install (`--frozen-lockfile`) | PASS | 7.7 s |
| typecheck | PASS | 4.7 s |
| build | PASS | 12.3 s |
| test | PASS | 56.0 s |
| scenario | PASS | 5.4 s |
| ui (start, wait for the secret line, stop) | PASS | 4.7 s |

No step failed or was skipped. After the run, no `uninvited ui` process was left and the temporary directory was gone. The node processes still running belonged to unrelated tools.

## 6. Author checklist (7.5)

- [ ] Review the path and handle mentions in section 2 and decide whether to keep them.
- [ ] Commit `.kiro/specs/submission-prep/` and decide on `.vscode/`.
- [ ] Re-run `node scripts/scan-secrets.mjs` just before publishing.
- [ ] Confirm the fresh-clone result in section 5.
- [ ] Check the README and drafts for `TODO(author):` markers.
- [ ] Make the repository public: `gh repo edit --visibility public --accept-visibility-change-consequences`
- [ ] Confirm CI and the smoke workflow pass on the public repository.
