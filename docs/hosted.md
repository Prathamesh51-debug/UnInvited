# Hosted mode

With HOSTED_MODE=1, the demo homepage links to the self-serve workspace app at /connect. The demo also works at /watch. A visitor gets an isolated workspace with no account. Each workspace has its own root key, lockfile, invitations, usage counters, revocations, audit rows, and gateway at `POST /mcp/<workspace id>`. Operator setup is in [docs/deploy.md](deploy.md).

How to use it:
1. Create a workspace. The page shows the workspace key once. Save it now. The server keeps only a keyed hash and cannot show it again.
2. Add the built-in demo server (it runs in-process and opens no socket, with a changeling toggle), or add a remote server by `https` URL.
3. Approve the server's tools, which pins their fingerprints.
4. Map resource paths, then create an invitation and narrow it. The token text appears once, in the response that creates it. The server keeps no token text, so narrowing needs the parent token pasted in again.
5. Copy the gateway URL and the Kiro `mcp.json` entry. The entry is HTTP only and holds the literal placeholder `<invitation>`, which you replace with your token. The live view shows only your workspace's events.

Limits:
- **Data is temporary by default.** It is lost on restart or redeploy unless the operator mounts a persistent disk at `DATA_DIR` and sets `DATA_PERSISTENT=1`. The Render Free instance has no disk. The UI shows a banner while the workspace is ephemeral. Workspaces idle for 7 days are deleted.
- **The key lives in browser `localStorage`.** Any script running on the site's origin can read it. There are no accounts and no recovery: a lost key means a lost workspace. Key rotation exists and invalidates the old key.
- **Single instance.** The store is SQLite in one process, with no coordination between instances.
- **Per-IP rate limits depend on `CLIENT_IP_HEADER`.** Behind a proxy, if it is unset, every client shares the proxy's address. If it is set to a header the proxy does not overwrite, clients can spoof it.
- **Remote servers: `https` only, port 443 or 8443, no stdio.** Hosted mode starts no child process. Header values are literals, sealed at rest with AES-256-GCM under the master key, and not `env:NAME` references.
- **SSRF filter scope.** Hostnames are resolved once, every answer is checked against loopback, private, link-local, carrier-grade NAT, multicast, reserved, documentation, and cloud-metadata ranges (IPv4 and IPv6, including IPv4-mapped, 6to4, and NAT64 forms), and the connection goes to the checked address. Redirects are not followed. It cannot stop a public server from misbehaving, and it does not protect against a master key leak or a malicious operator. The operator can read the decrypted data in memory.
- Each workspace has quotas on servers, tools, invitations, and calls per minute (see [deploy.md](deploy.md)). The same two checks run on every call as in local use.
