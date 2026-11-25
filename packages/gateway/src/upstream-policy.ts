export type PolicyReason =
  | 'scheme_denied'
  | 'userinfo_denied'
  | 'host_denied'
  | 'connect_timeout'
  | 'response_timeout'
  | 'response_too_large';

export class PolicyError extends Error {
  readonly reason: PolicyReason;
  constructor(reason: PolicyReason, message: string) {
    super(message);
    this.name = 'PolicyError';
    this.reason = reason;
  }
}

export interface UpstreamPolicy {
  /** Called before connecting. Rejects by throwing PolicyError(reason). */
  checkUrl(url: URL): void;
  readonly connectTimeoutMs: number;
  readonly responseTimeoutMs: number;
  readonly maxResponseBytes: number;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', '::1', 'localhost']);

/** https always; http only for loopback hosts; no userinfo; 5 s connect, 30 s response, 8 MiB cap. */
export function defaultUpstreamPolicy(): UpstreamPolicy {
  return {
    checkUrl(url: URL): void {
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new PolicyError('scheme_denied', 'upstream URL scheme must be https or http');
      }
      if (url.username !== '' || url.password !== '') {
        throw new PolicyError('userinfo_denied', 'upstream URL must not contain userinfo');
      }
      if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
        throw new PolicyError('host_denied', 'http upstream URLs must use a loopback host');
      }
    },
    connectTimeoutMs: 5000,
    responseTimeoutMs: 30000,
    maxResponseBytes: 8 * 1024 * 1024,
  };
}
