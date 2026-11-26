// Console secret and sessions (requirements 2.1 to 2.5). Only SHA-256 digests are kept and compared,
// with timingSafeEqual, so comparison time does not depend on how much of a guess matches.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface SessionStoreOptions {
  /** Default 8. The oldest session is evicted beyond this. */
  maxSessions?: number;
  /** Default 10. After this many failed exchanges every exchange is locked until restart. */
  maxFailures?: number;
  /** Default 8 hours. */
  sessionTtlMs?: number;
  now?: () => number;
}

export type ExchangeResult =
  | { status: 'ok'; session: string }
  | { status: 'rejected' }
  | { status: 'locked' };

export interface SessionStore {
  /** The one-time secret. The caller prints it once and keeps no other copy. */
  readonly secret: string;
  exchange(candidate: unknown): ExchangeResult;
  verify(bearer: unknown): boolean;
  /** Number of live sessions (for tests). */
  size(): number;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function createSessionStore(options: SessionStoreOptions = {}): SessionStore {
  const maxSessions = options.maxSessions ?? 8;
  const maxFailures = options.maxFailures ?? 10;
  const ttl = options.sessionTtlMs ?? 8 * 60 * 60 * 1000;
  const now = options.now ?? Date.now;
  const secret = randomBytes(32).toString('base64url');
  const secretDigest = digest(secret);
  let secretUsed = false;
  let failures = 0;
  // Insertion order is age order.
  const sessions: { digest: Buffer; expires: number }[] = [];

  function prune(): void {
    const t = now();
    for (let i = sessions.length - 1; i >= 0; i--) if ((sessions[i] as { expires: number }).expires <= t) sessions.splice(i, 1);
  }

  return {
    secret,
    exchange(candidate) {
      if (failures >= maxFailures) return { status: 'locked' };
      // Always compute the comparison, even if the secret is used, so timing is uniform.
      const match = typeof candidate === 'string' && timingSafeEqual(digest(candidate), secretDigest);
      if (!match || secretUsed) {
        failures++;
        return { status: 'rejected' };
      }
      secretUsed = true;
      const session = randomBytes(32).toString('base64url');
      prune();
      sessions.push({ digest: digest(session), expires: now() + ttl });
      while (sessions.length > maxSessions) sessions.shift();
      return { status: 'ok', session };
    },
    verify(bearer) {
      if (typeof bearer !== 'string' || bearer === '') return false;
      prune();
      const d = digest(bearer);
      let found = false;
      for (const s of sessions) if (timingSafeEqual(s.digest, d)) found = true;
      return found;
    },
    size() {
      prune();
      return sessions.length;
    },
  };
}
