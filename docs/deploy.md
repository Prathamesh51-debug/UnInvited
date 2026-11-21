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

## Why `ALLOWED_HOSTS` is required

Off loopback the server checks `Host` and `Origin` against this list, which is the defense against DNS rebinding (security invariant 8). With `HOST=0.0.0.0` and an empty list, the server refuses to start instead of accepting any host. Set it to the public name of your deployment, for example `uninvited.example.com`.

## Fly.io

Create an app with `fly launch --no-deploy`, set `internal_port = 8080` in `fly.toml`, set the variable with `fly secrets set ALLOWED_HOSTS=<your-app>.fly.dev`, then `fly deploy`. See the [Fly.io docs](https://fly.io/docs/) for configuration details.

## Render

Create a Web Service from this repo with the Docker runtime and name it `UnInvited`. Set the environment variable `ALLOWED_HOSTS=uninvited.onrender.com` and use `/healthz` as the health check path. See the [Render docs](https://render.com/docs) for details.

The Free instance type sleeps after a period without traffic, so the first request after a pause is slow or fails. Switch to the Starter instance type before judging.
