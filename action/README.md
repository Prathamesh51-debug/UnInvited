# UnInvited change watch (GitHub Action)

A composite action that runs `uninvited diff --ci` against the servers in a gateway config and compares them with the committed `uninvited.lock`.

## What it does

1. Sets up pnpm (from `packageManager` in `package.json`) and Node (from `.nvmrc`).
2. Runs `pnpm install --frozen-lockfile`.
3. Builds the gateway (`pnpm --filter @uninvited/gateway build`).
4. Runs `node packages/gateway/bin/uninvited.mjs diff --ci --config <config-path>`.

The markdown summary goes to stdout and is appended to `$GITHUB_STEP_SUMMARY`.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | Every server's identity and tools match the lock. |
| 1 | An added, removed, or changed tool, an unapproved identity, or an unreachable server. |
| 2 | Bad flags or input (for example a missing or corrupt lockfile). |

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `config-path` | `uninvited.config.json` | Gateway config, relative to `working-directory`. |
| `working-directory` | `.` | Directory holding the checkout with `package.json`, `.nvmrc`, `pnpm-lock.yaml`, and `packages/gateway`. |

## Requirements

- **Checkout is your job.** The action does not check out code. Run `actions/checkout` first. The checked-out directory must contain the UnInvited workspace and the committed `uninvited.lock` the config points to.
- **Least privilege.** The action only reads the repository and writes nothing to it. Use `permissions: contents: read`.
- **Header secrets.** Upstream header values written as `env:NAME` in the config are read from the environment when the gateway connects. Store the values as repository secrets and map them in the workflow's `env:` block. Never put the value in `uninvited.config.json`.
- **Reachability.** The runner must be able to reach each configured remote server over the network, or start each stdio server itself. The action does not install runtimes for stdio servers. A server that cannot be reached fails the job (exit 1).
- **No floating tags.** The action's own dependencies are pinned to commit SHAs with the release tag in a trailing comment, the same as `.github/workflows/ci.yml`. Pin the action the same way in your workflow.

## Example workflow

```yaml
name: change-watch

on:
  pull_request:
  schedule:
    - cron: "17 6 * * *"

permissions:
  contents: read

jobs:
  diff:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      # Replace <commit-sha> with the full commit SHA of the UnInvited revision you trust.
      - uses: <owner>/<repo>/action@<commit-sha> # <release tag>
        with:
          config-path: uninvited.config.json
        env:
          UPSTREAM_TOKEN: ${{ secrets.UPSTREAM_TOKEN }}
```

In `uninvited.config.json`, a header value of `env:UPSTREAM_TOKEN` is resolved from that environment variable at connect time.
