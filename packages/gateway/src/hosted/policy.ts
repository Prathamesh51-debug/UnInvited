import { PolicyError, type UpstreamPolicy } from '../upstream-policy.js';
import { classifyAddress, parseIPv4Strict } from './ssrf.js';

/**
 * Hosted upstream policy: https only, no userinfo, port 443 or 8443, no reserved IP literal, no
 * local-only hostnames, no process spawning (the URL type cannot name a command). `checkUrl` is
 * synchronous, so DNS vetting is the connector's job. Reads no environment variables.
 *
 * Reserved ranges: IANA special-purpose registries (see ssrf.ts).
 */

const ALLOWED_PORTS: ReadonlySet<string> = new Set(['', '443', '8443']); // URL drops the default port 443
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain'];

const denyHost = (msg = 'upstream host is not allowed'): PolicyError => new PolicyError('host_denied', msg);

export interface HostedUpstreamPolicy extends UpstreamPolicy {
  /**
   * Parse an upstream URL string. Rejects IP literals written in non-canonical forms (decimal, octal,
   * hex, short, trailing dot, percent-encoded) instead of letting the WHATWG parser rewrite them.
   * Throws PolicyError.
   */
  parseUrl(text: string): URL;
}

function rawHost(text: string): string {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#\\]*)/.exec(text);
  if (m === null) throw new PolicyError('scheme_denied', 'upstream URL must be absolute');
  let auth = m[1] as string;
  const at = auth.lastIndexOf('@');
  if (at >= 0) auth = auth.slice(at + 1);
  if (auth.startsWith('[')) {
    const end = auth.indexOf(']');
    return end < 0 ? auth : auth.slice(0, end + 1);
  }
  const colon = auth.indexOf(':');
  return colon >= 0 ? auth.slice(0, colon) : auth;
}

/** A host made only of numeric labels (decimal or 0x hex) is an IPv4 literal to the URL parser. */
const NUMERIC_LABEL = /^(0[xX][0-9a-fA-F]*|[0-9]+)$/;

function checkRawHost(host: string): void {
  if (/[^\x21-\x7e]/.test(host) || host.includes('%')) throw denyHost();
  if (host.startsWith('[')) return; // IPv6 literal: classified in checkUrl on the canonical form
  const trimmed = host.endsWith('.') ? host.slice(0, -1) : host;
  const labels = trimmed.split('.');
  if (labels.every((l) => NUMERIC_LABEL.test(l)) || NUMERIC_LABEL.test(labels[labels.length - 1] as string)) {
    // Numeric host: only the strict canonical dotted quad passes, with no trailing dot.
    if (host.endsWith('.') || parseIPv4Strict(host) === undefined) throw denyHost();
  }
}

function checkHostname(hostname: string): void {
  if (hostname.startsWith('[')) {
    if (!classifyAddress(hostname.slice(1, -1)).allowed) throw denyHost();
    return;
  }
  if (hostname === '' || hostname.endsWith('.')) throw denyHost();
  if (parseIPv4Strict(hostname) !== undefined) {
    if (!classifyAddress(hostname).allowed) throw denyHost();
    return;
  }
  if (hostname === 'localhost' || LOCAL_SUFFIXES.some((s) => hostname.endsWith(s))) throw denyHost();
}

/** 5 s connect, 30 s response, 4 MiB cap. */
export function createHostedPolicy(): HostedUpstreamPolicy {
  const policy: HostedUpstreamPolicy = {
    checkUrl(url: URL): void {
      if (url.protocol !== 'https:') throw new PolicyError('scheme_denied', 'hosted upstream URL must use https');
      if (url.username !== '' || url.password !== '') {
        throw new PolicyError('userinfo_denied', 'upstream URL must not contain userinfo');
      }
      if (!ALLOWED_PORTS.has(url.port)) throw denyHost('upstream port is not allowed');
      checkHostname(url.hostname.toLowerCase());
    },
    parseUrl(text: string): URL {
      if (typeof text !== 'string' || /[\u0000-\u0020\u007f]/.test(text)) {
        throw new PolicyError('scheme_denied', 'upstream URL is not valid');
      }
      checkRawHost(rawHost(text));
      let url: URL;
      try {
        url = new URL(text);
      } catch {
        throw new PolicyError('scheme_denied', 'upstream URL is not valid');
      }
      policy.checkUrl(url);
      return url;
    },
    connectTimeoutMs: 5000,
    responseTimeoutMs: 30000,
    maxResponseBytes: 4 * 1024 * 1024,
  };
  return policy;
}
