/** Host and Origin validation (security invariant 8). Pure; no I/O. */

export interface HostParts {
  /** Lower-case hostname without a trailing dot; IPv6 keeps its brackets. */
  hostname: string;
  port: number | undefined;
}

const HOST_SHAPE = /^(\[[0-9a-f:.]+\]|[a-z0-9_.-]+)(?::([0-9]{1,5}))?$/i;

/** Parses `host`, `host:port`, `[v6]` or `[v6]:port`. Returns undefined for anything malformed. */
export function parseHostPort(raw: string | undefined): HostParts | undefined {
  if (raw === undefined || raw.length === 0 || raw.length > 255) return undefined;
  const m = HOST_SHAPE.exec(raw);
  if (m === null) return undefined;
  let hostname = (m[1] ?? '').toLowerCase();
  if (hostname.endsWith('.') && !hostname.startsWith('[')) hostname = hostname.slice(0, -1);
  if (hostname.length === 0 || hostname === '.' || hostname.startsWith('.') || hostname.endsWith('.')) return undefined;
  if (hostname.includes('..')) return undefined;
  let port: number | undefined;
  if (m[2] !== undefined) {
    port = Number(m[2]);
    if (port > 65535) return undefined;
  }
  return { hostname, port };
}

/**
 * True when the Host header names an allow-list entry. An entry without a port matches any port;
 * an entry with a port must match exactly. Absent or malformed headers, and malformed entries, never match.
 */
export function hostAllowed(hostHeader: string | undefined, allowed: readonly string[]): boolean {
  const host = parseHostPort(hostHeader);
  if (host === undefined) return false;
  for (const entry of allowed) {
    const e = parseHostPort(entry);
    if (e === undefined || e.hostname !== host.hostname) continue;
    if (e.port === undefined || e.port === host.port) return true;
  }
  return false;
}

/**
 * Absent Origin passes (non-browser clients). A present Origin must be an http(s) origin
 * without credentials whose host satisfies the allow-list.
 */
export function originAllowed(origin: string | undefined, allowed: readonly string[]): boolean {
  if (origin === undefined) return true;
  if (origin !== origin.trim() || !/^https?:\/\/[^/?#\\\s]+$/i.test(origin)) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return hostAllowed(`${url.hostname}:${port}`, allowed);
}
