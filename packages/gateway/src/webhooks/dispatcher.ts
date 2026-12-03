import { randomUUID } from 'node:crypto';
import type { GatewayEvent } from '../events.js';
import { PolicyError, defaultUpstreamPolicy } from '../upstream-policy.js';
import type { UpstreamPolicy } from '../upstream-policy.js';
import { policedFetch } from '../upstream.js';
import { classifyEvent } from './classify.js';
import { buildPayload, serializeForFormat } from './payload.js';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signPayload } from './sign.js';
import type { WebhookDefinition } from './types.js';

export const DELIVERY_HEADER = 'X-UnInvited-Delivery';

export const DEFAULT_QUEUE_CAPACITY = 50;
export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_TIMEOUT_MS = 5000;
export const DEFAULT_BASE_DELAY_MS = 1000;
export const DEFAULT_MAX_DELAY_MS = 16_000;
export const DEFAULT_DISABLE_AFTER = 3;
export const DEFAULT_RATE_LIMIT = { maxDeliveries: 60, perMs: 60_000 } as const;
/** Bytes of a response read and discarded, at most; the body is never kept. */
const DRAIN_CAP_BYTES = 64 * 1024;

export interface WebhookDispatcherDeps {
  /**
   * Sends the POST. Local mode: `createLocalWebhookFetch()`. Hosted mode: the DNS-pinned
   * `createHostedFetch(...)` from hosted/connector.ts, so SSRF checks are not duplicated here.
   */
  fetchImpl: typeof fetch;
  /** Turns the stored secret into signing key text (hosted: unseal). Default: the stored text. */
  resolveSecret?: (def: WebhookDefinition) => string | Promise<string>;
  /** Checks whether a queued definition is still active, just before an HTTP attempt. */
  isActive?: (def: WebhookDefinition) => boolean | Promise<boolean>;
  /** Milliseconds since the epoch. Default `Date.now`. */
  now?: () => number;
  /** Resolves after `ms`, or early when `signal` aborts. Default uses a real timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Returns a number in [0, 1). Default `Math.random`. */
  random?: () => number;
  /** Pending deliveries kept per webhook; the oldest is dropped beyond this. Default 50. */
  queueCapacity?: number;
  /** Attempts per delivery, including the first. Default 5. */
  maxAttempts?: number;
  /** Per-attempt timeout. Default 5000. */
  timeoutMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Consecutive fully failed deliveries before a webhook is disabled. Default 3. */
  disableAfter?: number;
  /**
   * Fixed-window cap on accepted deliveries for this dispatcher. Hosted mode builds one
   * dispatcher per workspace, so this is a per-workspace limit. Default 60 per minute.
   */
  rateLimit?: { maxDeliveries: number; perMs: number };
  /** Called once when a webhook is disabled so the owner can persist `disabledAtMs`. Must not throw. */
  onDisable?: (webhookId: string, atMs: number) => void;
}

export interface WebhookDispatcherStats {
  delivered: number;
  /** Deliveries that failed permanently or exhausted every attempt. */
  failed: number;
  /** Dropped because the webhook's queue was full (the oldest pending item). */
  droppedQueueFull: number;
  /** Rejected by the rate limit. */
  droppedRateLimited: number;
  /** Dropped because the webhook was disabled or the dispatcher was closed. */
  droppedInactive: number;
  /** Total HTTP attempts started. */
  attempts: number;
}

export interface WebhookDispatcher {
  /** Non-blocking; never throws. */
  enqueue(def: WebhookDefinition, event: GatewayEvent): void;
  stats(): WebhookDispatcherStats;
  isDisabled(webhookId: string): boolean;
  /** Stops accepting work, drops pending items, aborts in-flight attempts, and waits for workers to end. */
  close(): Promise<void>;
}

/** Local mode fetch: URL checked against the policy, then connect timeout and size cap from `policedFetch`. */
export function createLocalWebhookFetch(
  policy: UpstreamPolicy = defaultUpstreamPolicy(),
  base: typeof fetch = fetch,
): typeof fetch {
  const policed = policedFetch(policy, base);
  return async (input, init) => {
    const raw = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new PolicyError('scheme_denied', 'webhook URL is not valid');
    }
    policy.checkUrl(url);
    return policed(input, init);
  };
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

interface Item {
  def: WebhookDefinition;
  bodyText: string;
  deliveryId: string;
}

type Outcome = 'ok' | 'retry' | 'permanent' | 'inactive';

async function untilAborted<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([action(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function posInt(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isInteger(v) && v > 0 ? v : fallback;
}

export function createWebhookDispatcher(deps: WebhookDispatcherDeps): WebhookDispatcher {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const capacity = posInt(deps.queueCapacity, DEFAULT_QUEUE_CAPACITY);
  const maxAttempts = posInt(deps.maxAttempts, DEFAULT_MAX_ATTEMPTS);
  const timeoutMs = posInt(deps.timeoutMs, DEFAULT_TIMEOUT_MS);
  const baseDelayMs = posInt(deps.baseDelayMs, DEFAULT_BASE_DELAY_MS);
  const maxDelayMs = posInt(deps.maxDelayMs, DEFAULT_MAX_DELAY_MS);
  const disableAfter = posInt(deps.disableAfter, DEFAULT_DISABLE_AFTER);
  const limit = {
    maxDeliveries: posInt(deps.rateLimit?.maxDeliveries, DEFAULT_RATE_LIMIT.maxDeliveries),
    perMs: posInt(deps.rateLimit?.perMs, DEFAULT_RATE_LIMIT.perMs),
  };

  const counters: WebhookDispatcherStats = {
    delivered: 0,
    failed: 0,
    droppedQueueFull: 0,
    droppedRateLimited: 0,
    droppedInactive: 0,
    attempts: 0,
  };
  const queues = new Map<string, Item[]>();
  const workers = new Set<Promise<void>>();
  const failureStreak = new Map<string, number>();
  const disabled = new Set<string>();
  const lifetime = new AbortController();
  let closed = false;
  let windowStart = now();
  let windowCount = 0;

  function admit(): boolean {
    const t = now();
    if (t - windowStart >= limit.perMs || t < windowStart) {
      windowStart = t;
      windowCount = 0;
    }
    if (windowCount >= limit.maxDeliveries) return false;
    windowCount++;
    return true;
  }

  function backoff(attempt: number): number {
    const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
    // Equal jitter: half fixed, half random, so a retry is never immediate.
    return Math.floor(ceiling / 2 + random() * (ceiling / 2));
  }

  async function attempt(item: Item): Promise<Outcome> {
    const controller = new AbortController();
    const onClose = (): void => controller.abort();
    lifetime.signal.addEventListener('abort', onClose, { once: true });
    if (lifetime.signal.aborted) onClose();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let received: Outcome | undefined;
    try {
      return await untilAborted(controller.signal, async () => {
        const secret = await (deps.resolveSecret ?? ((d) => d.secretSealed))(item.def);
        controller.signal.throwIfAborted();
        if (deps.isActive !== undefined && !(await deps.isActive(item.def))) return 'inactive';
        controller.signal.throwIfAborted();
        const bytes = new TextEncoder().encode(item.bodyText);
        const timestamp = String(Math.floor(now() / 1000));
        const headers = {
          'content-type': 'application/json',
          [SIGNATURE_HEADER]: signPayload(secret, bytes, timestamp),
          [TIMESTAMP_HEADER]: timestamp,
          [DELIVERY_HEADER]: item.deliveryId,
        };
        counters.attempts++;
        const res = await deps.fetchImpl(item.def.url, {
          method: 'POST',
          headers,
          body: bytes,
          redirect: 'manual',
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          await discard(res, controller.signal);
          controller.signal.throwIfAborted();
        }
        const status = res.status;
        if (status >= 200 && status < 300) received = 'ok';
        else if (status === 408 || status === 429 || status >= 500) received = 'retry';
        else received = 'permanent';
        await discard(res, controller.signal);
        return received;
      });
    } catch (err) {
      // Once headers arrive, a slow or unreadable body cannot change the delivery result.
      if (received !== undefined) return received;
      if (err instanceof PolicyError && err.reason !== 'connect_timeout' && err.reason !== 'response_timeout') {
        return 'permanent';
      }
      return 'retry';
    } finally {
      clearTimeout(timer);
      lifetime.signal.removeEventListener('abort', onClose);
    }
  }

  /** Reads and throws away at most DRAIN_CAP_BYTES, then cancels. The body is never stored or logged. */
  async function discard(res: Response, signal: AbortSignal): Promise<void> {
    const body = res.body;
    if (body === null) return;
    const reader = body.getReader();
    const cancel = (): void => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) {
        cancel();
        return;
      }
      let seen = 0;
      while (!signal.aborted && seen < DRAIN_CAP_BYTES) {
        const { done, value } = await reader.read();
        if (done) return;
        seen += value.byteLength;
      }
      if (!signal.aborted) cancel();
    } catch {
      // an unreadable body does not change the outcome
    } finally {
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  }

  async function deliver(item: Item): Promise<'ok' | 'failed' | 'inactive'> {
    for (let n = 1; n <= maxAttempts; n++) {
      if (closed || disabled.has(item.def.id)) return 'inactive';
      const outcome = await attempt(item);
      if (outcome === 'ok' || outcome === 'inactive') return outcome;
      if (outcome === 'permanent' || n === maxAttempts) return 'failed';
      await untilAborted(lifetime.signal, () => sleep(backoff(n), lifetime.signal));
    }
    return 'failed';
  }

  function disable(id: string): void {
    disabled.add(id);
    const q = queues.get(id);
    if (q !== undefined) {
      counters.droppedInactive += q.length;
      q.length = 0;
    }
    try {
      deps.onDisable?.(id, now());
    } catch {
      // the owner's persistence failure must not reach the event bus
    }
  }

  async function work(id: string): Promise<void> {
    const q = queues.get(id);
    while (q !== undefined && q.length > 0 && !closed) {
      const item = q.shift() as Item;
      let outcome: Awaited<ReturnType<typeof deliver>> = 'failed';
      try {
        outcome = await deliver(item);
      } catch {
        // The dispatcher may be closing while a retry is waiting.
      }
      if (closed) break;
      if (outcome === 'inactive') {
        counters.droppedInactive++;
      } else if (outcome === 'ok') {
        counters.delivered++;
        failureStreak.set(id, 0);
      } else {
        counters.failed++;
        const streak = (failureStreak.get(id) ?? 0) + 1;
        failureStreak.set(id, streak);
        if (streak >= disableAfter) disable(id);
      }
    }
    if (q !== undefined && q.length === 0) queues.delete(id);
  }

  function startWorker(id: string): void {
    const p = work(id).finally(() => {
      workers.delete(p);
    });
    workers.add(p);
  }

  function enqueue(def: WebhookDefinition, event: GatewayEvent): void {
    try {
      if (closed || disabled.has(def.id) || def.disabledAtMs !== undefined) {
        counters.droppedInactive++;
        return;
      }
      for (const type of classifyEvent(event)) {
        if (!def.subscribedTypes.includes(type)) continue;
        if (!admit()) {
          counters.droppedRateLimited++;
          continue;
        }
        const deliveryId = randomUUID();
        const bodyText = JSON.stringify(serializeForFormat(def.format, buildPayload(def, event, type, deliveryId)));
        let q = queues.get(def.id);
        const running = q !== undefined;
        if (q === undefined) {
          q = [];
          queues.set(def.id, q);
        }
        if (q.length >= capacity) {
          q.shift();
          counters.droppedQueueFull++;
        }
        q.push({ def, bodyText, deliveryId });
        if (!running) startWorker(def.id);
      }
    } catch {
      // never throw into the event bus
    }
  }

  return {
    enqueue,
    stats: () => ({ ...counters }),
    isDisabled: (id) => disabled.has(id),
    async close() {
      closed = true;
      for (const q of queues.values()) {
        counters.droppedInactive += q.length;
        q.length = 0;
      }
      lifetime.abort();
      await Promise.allSettled([...workers]);
    },
  };
}
