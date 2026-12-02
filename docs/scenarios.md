# Dashboard and scenarios
Five scripted delegation scenarios run three scripted agents through real gateways. Watch them in the dashboard or print one in the terminal.
- Scenario CLI (builds first, then prints one line per step; exit 0 ok, 1 error, 2 usage):
  ```powershell
  pnpm scenario changeling-swap
  ```
  Names: `legit-delegation`, `escalation-attempt`, `changeling-swap`, `stale-token-after-swap`, `path-traversal`.
- Dashboard locally:
  ```powershell
  pnpm --filter @uninvited/dashboard build
  pnpm --filter @uninvited/dashboard-server build
  pnpm --filter @uninvited/dashboard-server start
  ```
  Open <http://127.0.0.1:8080>. The server binds to `127.0.0.1` by default and validates `Host` and `Origin`. Binding off loopback (`HOST=0.0.0.0`) needs `ALLOWED_HOSTS` set, or the server refuses to start.
- Docker image and deploy notes: [docs/deploy.md](deploy.md).
