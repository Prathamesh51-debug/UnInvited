# Deploying the dashboard

The repo builds one container image that serves the dashboard and its sandboxed scenario API. No host is chosen and nothing is deployed from this repo.

## Build and run

```sh
docker build -t uninvited-dashboard:local .
docker run --rm -p 8080:8080 -e ALLOWED_HOSTS=localhost:8080,127.0.0.1:8080 uninvited-dashboard:local
```

Open `http://localhost:8080`. The image runs as the non-root user `app` and has a `HEALTHCHECK` on `/healthz`.

## Variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | Listen port. |
| `HOST` | `0.0.0.0` in the image, `127.0.0.1` otherwise | Bind address. Use `0.0.0.0` only in the container. |
| `ALLOWED_HOSTS` | none in the image | Comma list of `host` or `host:port` values the server accepts in the `Host` and `Origin` headers. Required. |
| `HSTS` | off | Turns on the `Strict-Transport-Security` header. Set it only behind HTTPS. |
| `CLIENT_IP_HEADER` | unset | Header that carries the client IP behind a trusted proxy, used by the rate limiter. |
| `MAX_SANDBOXES` | `50` | Most sandboxes alive at once. |
| `SANDBOX_TTL_MS` | `900000` | Idle lifetime of a sandbox in milliseconds. |

## Hosted mode

The demo is available at the homepage and at /watch. Set HOSTED_MODE=1 to enable workspace setup at /connect. Each visitor creates a workspace with its own root key, invitations, and gateway at `POST /mcp/<workspace id>`. Hosted mode accepts remote `https` upstreams only (no stdio) and refuses private and reserved addresses. The server will not start in hosted mode without a valid `UNINVITED_MASTER_KEY`.

| Variable | Default | Meaning |
|---|---|---|
| `HOSTED_MODE` | `0` | `1` turns hosted mode on. Only `0` and `1` are accepted. |
| `UNINVITED_MASTER_KEY` | none | Required in hosted mode. Base64 of exactly 32 random bytes. Seals each workspace's root key and header values and keys the workspace-key hashes. Never put it in the image, the repo, or a log. |
| `DATA_DIR` | `/data` in the image, `<tmpdir>/uninvited-hosted` otherwise | Directory of the SQLite database. In the image it is owned by the non-root `app` user. |
| `DATA_PERSISTENT` | `0` | Set `1` only when `DATA_DIR` is on storage that survives restarts. It decides whether the UI tells users their data is temporary. |
| `PUBLIC_BASE_URL` | derived from the validated `Host` header | Public origin used in gateway URLs, for example `https://uninvited.example.com`. |
| `MAX_WORKSPACES` | `500` | Most workspaces stored at once. Creation answers 503 at the cap. |
| `WORKSPACE_IDLE_TTL_MS` | `604800000` (7 days) | A workspace unused for this long is deleted. |
| `WORKSPACE_CREATE_MAX` | `5` | Workspace creations one client IP may burst, then one more per minute. |
| `WS_MAX_SERVERS` | `5` | Upstream servers per workspace. |
| `WS_MAX_TOOLS` | `50` | Tools per workspace. |
| `WS_MAX_INVITATIONS` | `50` | Invitations per workspace. |
| `WS_CALLS_PER_MINUTE` | `120` | Gateway calls per workspace per minute. |
| `WS_AUDIT_ROWS` | `1000` | Audit rows kept per workspace. |
| `CLIENT_IP_HEADER` | unset | Behind a proxy, set this (for example `x-forwarded-for` or `cf-connecting-ip`) so the per-IP creation limit sees real client addresses. Set it only when the proxy overwrites the header. |

Generate a master key and keep it in the host's secret store:

```sh
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))"
```

Losing or changing the master key makes every stored workspace unreadable. Back it up separately from the data.

Run the image in hosted mode:

```sh
docker run --rm -p 8080:8080 -e ALLOWED_HOSTS=localhost:8080,127.0.0.1:8080 \
  -e HOSTED_MODE=1 -e UNINVITED_MASTER_KEY="<generated key>" uninvited-dashboard:local
```

Without `-v` this keeps its data inside the container, so it is lost when the container is removed. Add `-v uninvited-data:/data -e DATA_PERSISTENT=1` to keep it.

## Why `ALLOWED_HOSTS` is required

Off loopback the server checks `Host` and `Origin` against this list, which is the defense against DNS rebinding (security invariant 8). With `HOST=0.0.0.0` and an empty list, the server refuses to start instead of accepting any host. Set it to the public name of your deployment, for example `uninvited.example.com`.

## Fly.io

Create an app with `fly launch --no-deploy`, set `internal_port = 8080` in `fly.toml`, set the variable with `fly secrets set ALLOWED_HOSTS=<your-app>.fly.dev`, then `fly deploy`. See the [Fly.io docs](https://fly.io/docs/) for configuration details.

## Render

Create a Web Service from this repo with the Docker runtime and name it `UnInvited`. Set the environment variable `ALLOWED_HOSTS=uninvited.onrender.com` and use `/healthz` as the health check path. See the [Render docs](https://render.com/docs) for details.

### Render, hosted mode

1. Add the `HOSTED_MODE=1` environment variable.
2. Generate the master key with the command above and add it as `UNINVITED_MASTER_KEY` in the dashboard, as a secret environment variable. Do not put it in `render.yaml` or the repo.
3. Set `ALLOWED_HOSTS` and `PUBLIC_BASE_URL` to the public name, for example `uninvited.onrender.com` and `https://uninvited.onrender.com`.
4. For data that survives restarts, use a paid instance type (Starter or above), add a persistent disk, and set its mount path to `/data` (the image's `DATA_DIR`). Then set `DATA_PERSISTENT=1`. Set `DATA_PERSISTENT=1` only with a disk. Without one, the UI would wrongly say data is kept. The `app` user must be able to write to the mount; if the server logs `DATA_DIR: cannot open the workspace database`, fix the disk's permissions. This was not checked on Render.
5. Keep the health check path `/healthz`.

The Free instance type has no persistent disk. Workspaces, keys, and invitations are lost on every restart and redeploy, so leave `DATA_PERSISTENT` unset there. The UI then shows its temporary-data notice. Users must be told to treat a Free deployment as a demo.

The Free instance type sleeps after a period without traffic, so the first request after a pause is slow or fails. Switch to the Starter instance type before judging.
