// Host and Origin checks for the console server (requirement 3.1 to 3.3). The MCP SDK validators compare
// hostnames only, so this one also requires the bound port. Runs before the body, auth, or static lookup.

const HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]'] as const;

export type GuardResult = { ok: true } | { ok: false; reason: 'host' | 'origin' };

function acceptedHosts(port: number): Set<string> {
  const out = new Set<string>();
  for (const h of HOSTNAMES) {
    out.add(`${h}:${port}`);
    // Browsers drop the port from Host when it is the scheme default.
    if (port === 80) out.add(h);
  }
  return out;
}

/** True when `host` is exactly an accepted loopback name with the bound port. Case-insensitive. */
export function isAcceptedHost(host: string | undefined, port: number): boolean {
  if (host === undefined) return false;
  return acceptedHosts(port).has(host.toLowerCase());
}

/** Absent Host is refused. An Origin, when present, must be `http://` plus an accepted Host. */
export function checkHostAndOrigin(
  headers: { host?: string | string[] | undefined; origin?: string | string[] | undefined },
  port: number,
): GuardResult {
  const host = headers.host;
  if (typeof host !== 'string' || !isAcceptedHost(host, port)) return { ok: false, reason: 'host' };
  const origin = headers.origin;
  if (origin === undefined) return { ok: true };
  if (typeof origin !== 'string') return { ok: false, reason: 'origin' };
  const lower = origin.toLowerCase();
  if (!lower.startsWith('http://') || !isAcceptedHost(lower.slice('http://'.length), port)) {
    return { ok: false, reason: 'origin' };
  }
  return { ok: true };
}
