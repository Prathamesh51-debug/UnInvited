/**
 * In-memory token bucket per (group, client IP) with an injected clock (milliseconds).
 * Arithmetic is integer only: one token is TOKEN_UNITS units and refill is `refillPerMinute` units per millisecond,
 * so the admission bound (capacity + floor(rate * elapsed)) holds exactly, without float drift.
 */

const TOKEN_UNITS = 60_000;
const EVICT_AFTER_FULL_MS = 60_000;
const SWEEP_INTERVAL_MS = 1_000;

export interface GroupLimit {
  capacity: number;
  refillPerMinute: number;
}

export const DEFAULT_GROUPS: Readonly<Record<string, GroupLimit>> = {
  create: { capacity: 5, refillPerMinute: 5 },
  run: { capacity: 10, refillPerMinute: 10 },
  /** Public tracker page, feed and stylesheet (read-only, unauthenticated). */
  tracker: { capacity: 30, refillPerMinute: 30 },
};

export type TakeResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Takes one token for the group and client IP. Unknown groups throw. */
  take(group: string, ip: string): TakeResult;
  /** Removes buckets that have been full for more than a minute. Returns the number removed. */
  sweep(): number;
  size(): number;
}

export interface RateLimiterOptions {
  now: () => number;
  groups?: Readonly<Record<string, GroupLimit>>;
  maxBuckets?: number;
}

interface Bucket {
  units: number;
  last: number;
  limit: GroupLimit;
}

function validate(name: string, l: GroupLimit): void {
  if (!Number.isSafeInteger(l.capacity) || l.capacity < 1 || !Number.isSafeInteger(l.refillPerMinute) || l.refillPerMinute < 1) {
    throw new RangeError(`rate limit group ${name} needs positive integer capacity and refillPerMinute`);
  }
}

export function createRateLimiter(opts: RateLimiterOptions): RateLimiter {
  const groups = opts.groups ?? DEFAULT_GROUPS;
  for (const [name, l] of Object.entries(groups)) validate(name, l);
  const maxBuckets = opts.maxBuckets ?? 10_000;
  const buckets = new Map<string, Bucket>(); // insertion order = least recently used first
  let lastSweep = opts.now();

  const capUnits = (l: GroupLimit): number => l.capacity * TOKEN_UNITS;
  const unitsAt = (b: Bucket, now: number): number =>
    Math.min(capUnits(b.limit), b.units + Math.max(0, now - b.last) * b.limit.refillPerMinute);
  /** Time at which the bucket is (or was) completely full again. */
  const fullAt = (b: Bucket): number => b.last + Math.ceil((capUnits(b.limit) - b.units) / b.limit.refillPerMinute);

  const sweep = (): number => {
    const now = opts.now();
    lastSweep = now;
    let removed = 0;
    for (const [key, b] of buckets) {
      if (now - fullAt(b) > EVICT_AFTER_FULL_MS) {
        buckets.delete(key);
        removed++;
      }
    }
    return removed;
  };

  return {
    take(group, ip) {
      const limit = groups[group];
      if (limit === undefined) throw new RangeError(`unknown rate limit group: ${group}`);
      const now = opts.now();
      if (now - lastSweep >= SWEEP_INTERVAL_MS) sweep();
      const key = `${group}\u0000${ip}`;
      let b = buckets.get(key);
      if (b === undefined) {
        if (buckets.size >= maxBuckets) {
          if (sweep() === 0) {
            const oldest = buckets.keys().next();
            if (!oldest.done) buckets.delete(oldest.value);
          }
        }
        b = { units: capUnits(limit), last: now, limit };
      } else {
        buckets.delete(key); // re-insert below to mark as most recently used
      }
      b.units = unitsAt(b, now);
      b.last = Math.max(b.last, now);
      let result: TakeResult;
      if (b.units >= TOKEN_UNITS) {
        b.units -= TOKEN_UNITS;
        result = { ok: true };
      } else {
        const waitMs = Math.ceil((TOKEN_UNITS - b.units) / limit.refillPerMinute);
        result = { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
      }
      buckets.set(key, b);
      return result;
    },
    sweep,
    size: () => buckets.size,
  };
}
