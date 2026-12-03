import { describe, expect, it } from 'vitest';
import type { GatewayEvent } from '../../src/events.js';
import { PolicyError } from '../../src/upstream-policy.js';
import {
  DEFAULT_DISABLE_AFTER,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_QUEUE_CAPACITY,
  DEFAULT_RATE_LIMIT,
  DEFAULT_TIMEOUT_MS,
  DELIVERY_HEADER,
  createWebhookDispatcher,
} from '../../src/webhooks/dispatcher.js';
import type { WebhookDispatcherDeps } from '../../src/webhooks/dispatcher.js';
import type { WebhookDefinition } from '../../src/webhooks/types.js';

const def: WebhookDefinition = {
  id: 'wh1',
  url: 'https://hooks.example/x',
  format: 'generic',
  subscribedTypes: ['call_denied'],
  secretSealed: 'shh',
  createdAtMs: 0,
};

const ev = (tool = 't'): GatewayEvent => ({ kind: 'call_denied', ts: '2026-12-03T10:00:00.000Z', alias: 'a', tool });

const ok = (): Response => new Response(null, { status: 200 });
const status = (s: number) => async (): Promise<Response> => new Response(null, { status: s });

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 1));
  expect(cond()).toBe(true);
}

/** Resolves immediately and records the requested delays. */
function fakeSleep(): { sleep: (ms: number) => Promise<void>; delays: number[] } {
  const delays: number[] = [];
  return { delays, sleep: async (ms) => void delays.push(ms) };
}

function make(
  fetchImpl: (input: unknown, init?: RequestInit) => Promise<Response>,
  extra: Partial<WebhookDispatcherDeps> = {},
) {
  const s = fakeSleep();
  const d = createWebhookDispatcher({
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sleep: s.sleep,
    random: () => 0,
    ...extra,
  });
  return { d, delays: s.delays };
}

describe('webhook dispatcher defaults', () => {
  it('exposes the documented bounds', () => {
    expect(DEFAULT_QUEUE_CAPACITY).toBe(50);
    expect(DEFAULT_MAX_ATTEMPTS).toBe(5);
    expect(DEFAULT_TIMEOUT_MS).toBe(5000);
    expect(DEFAULT_MAX_DELAY_MS).toBe(16_000);
    expect(DEFAULT_DISABLE_AFTER).toBe(3);
    expect(DEFAULT_RATE_LIMIT).toEqual({ maxDeliveries: 60, perMs: 60_000 });
  });
});

describe('queue bound', () => {
  it('drops the oldest pending delivery when the queue is full', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const tools: string[] = [];
    const { d } = make(
      async (_u, init) => {
        await gate;
        tools.push((JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as { tool: string }).tool);
        return ok();
      },
      { queueCapacity: 2 },
    );
    for (const t of ['t1', 't2', 't3', 't4', 't5']) d.enqueue(def, ev(t));
    expect(d.stats().droppedQueueFull).toBe(2);
    release();
    await until(() => d.stats().delivered === 3);
    expect(tools).toEqual(['t1', 't4', 't5']);
    await d.close();
  });

  it('keeps 50 pending by default and drops the 51st-oldest', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { d } = make(async () => {
      await gate;
      return ok();
    }, { rateLimit: { maxDeliveries: 1000, perMs: 60_000 } });
    for (let i = 0; i < 1 + DEFAULT_QUEUE_CAPACITY + 3; i++) d.enqueue(def, ev(`t${i}`));
    expect(d.stats().droppedQueueFull).toBe(3);
    release();
    await d.close();
  });

  it('enqueue never throws and returns nothing', async () => {
    const { d } = make(async () => ok(), {
      resolveSecret: () => {
        throw new Error('boom');
      },
      onDisable: () => {
        throw new Error('boom');
      },
      disableAfter: 1,
      maxAttempts: 1,
    });
    expect(d.enqueue(def, ev())).toBeUndefined();
    expect(() => d.enqueue({ ...def, subscribedTypes: null as never }, ev())).not.toThrow();
    expect(() => d.enqueue({ ...def, id: 'other' }, null as never)).not.toThrow();
    await until(() => d.isDisabled('wh1'));
    expect(() => d.enqueue(def, ev())).not.toThrow();
    await d.close();
    expect(() => d.enqueue(def, ev())).not.toThrow();
    expect(d.stats().droppedInactive).toBeGreaterThan(0);
  });

  it('ignores events outside the subscription', async () => {
    const { d } = make(async () => ok());
    d.enqueue({ ...def, subscribedTypes: ['tool_changed'] }, ev());
    expect(d.stats()).toMatchObject({ attempts: 0, delivered: 0, droppedInactive: 0 });
    await d.close();
  });
});

describe('retry bound', () => {
  it('fails twice then succeeds: delivered once with a stable delivery id', async () => {
    const ids: string[] = [];
    let n = 0;
    const { d, delays } = make(async (_u, init) => {
      ids.push((init?.headers as Record<string, string>)[DELIVERY_HEADER]!);
      return new Response(null, { status: ++n <= 2 ? 503 : 200 });
    });
    d.enqueue(def, ev());
    await until(() => d.stats().delivered === 1);
    expect(d.stats()).toMatchObject({ attempts: 3, delivered: 1, failed: 0 });
    expect(new Set(ids).size).toBe(1);
    expect(delays).toEqual([500, 1000]);
    await d.close();
  });

  it('stops after 5 attempts by default', async () => {
    const { d, delays } = make(status(500));
    d.enqueue(def, ev());
    await until(() => d.stats().failed === 1);
    expect(d.stats().attempts).toBe(5);
    expect(delays).toHaveLength(4);
    await d.close();
  });

  it.each([408, 429, 500, 502, 503, 504])('retries on %i', async (s) => {
    const { d } = make(status(s), { maxAttempts: 3 });
    d.enqueue(def, ev());
    await until(() => d.stats().failed === 1);
    expect(d.stats().attempts).toBe(3);
    await d.close();
  });

  it.each([301, 302, 307, 400, 401, 403, 404, 410, 422])('does not retry on %i', async (s) => {
    const { d, delays } = make(status(s));
    d.enqueue(def, ev());
    await until(() => d.stats().failed === 1);
    expect(d.stats().attempts).toBe(1);
    expect(delays).toEqual([]);
    await d.close();
  });

  it('retries on a network error', async () => {
    const { d } = make(
      async () => {
        throw new TypeError('fetch failed');
      },
      { maxAttempts: 3 },
    );
    d.enqueue(def, ev());
    await until(() => d.stats().failed === 1);
    expect(d.stats().attempts).toBe(3);
    await d.close();
  });

  it('treats a policy denial as final but a policy timeout as retryable', async () => {
    const denied = make(
      async () => {
        throw new PolicyError('scheme_denied', 'no');
      },
    );
    denied.d.enqueue(def, ev());
    await until(() => denied.d.stats().failed === 1);
    expect(denied.d.stats().attempts).toBe(1);

    const slow = make(
      async () => {
        throw new PolicyError('connect_timeout', 'slow');
      },
      { maxAttempts: 2 },
    );
    slow.d.enqueue(def, ev());
    await until(() => slow.d.stats().failed === 1);
    expect(slow.d.stats().attempts).toBe(2);
    await denied.d.close();
    await slow.d.close();
  });

  it('backoff stays within [ceiling/2, ceiling) and is capped at 16 s', async () => {
    for (const r of [0, 0.999999]) {
      const { d, delays } = make(status(503), { maxAttempts: 8, random: () => r });
      d.enqueue(def, ev());
      await until(() => d.stats().failed === 1);
      const ceilings = [1000, 2000, 4000, 8000, 16_000, 16_000, 16_000];
      expect(delays).toHaveLength(7);
      delays.forEach((ms, i) => {
        expect(ms).toBeGreaterThanOrEqual(ceilings[i]! / 2);
        expect(ms).toBeLessThanOrEqual(ceilings[i]!);
        expect(ms).toBeLessThanOrEqual(16_000);
      });
      await d.close();
    }
  });
});

it('drops queued work and retries when the destination is removed', async () => {
  let active = true;
  let retrying = false;
  let retry!: () => void;
  const retryDelay = new Promise<void>(resolve => { retry = resolve; });
  const { d } = make(status(503), {
    isActive: () => active,
    sleep: () => { retrying = true; return retryDelay; },
  });
  try {
    d.enqueue(def, ev());
    d.enqueue(def, ev());
    await until(() => retrying);
    active = false;
    retry();
    await until(() => d.stats().droppedInactive === 2);
    expect(d.stats()).toMatchObject({ attempts: 1, droppedInactive: 2, failed: 0 });
  } finally {
    retry();
    await d.close();
  }
});

describe('timeout', () => {
  it('keeps a successful delivery when the response body stalls', async () => {
    let cancelled = false;
    const { d } = make(async () => new Response(new ReadableStream({
      cancel: () => { cancelled = true; },
    })), { timeoutMs: 10, maxAttempts: 1 });
    try {
      d.enqueue(def, ev());
      await until(() => d.stats().delivered + d.stats().failed === 1);
      expect(d.stats()).toMatchObject({ attempts: 1, delivered: 1, failed: 0 });
      expect(cancelled).toBe(true);
    } finally {
      await d.close();
    }
  });

  it('closes while a signing key lookup is stalled and never sends after it resolves', async () => {
    let release!: (secret: string) => void;
    let started = false;
    let sends = 0;
    const key = new Promise<string>(resolve => { release = resolve; });
    const { d } = make(async () => { sends++; return ok(); }, {
      resolveSecret: () => { started = true; return key; },
    });
    d.enqueue(def, ev());
    await until(() => started);
    const closing = d.close();
    try {
      const elapsed = await Promise.race([closing.then(() => false), new Promise<boolean>(resolve => setTimeout(() => resolve(true), 100))]);
      expect(elapsed).toBe(false);
    } finally {
      release('ordinary-test-key');
      await closing;
    }
    expect(sends).toBe(0);
  });

  it('cancels a stalled response body on shutdown', async () => {
    let entered = false;
    let cancelled = false;
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const { d } = make(async () => new Response(new ReadableStream<Uint8Array>({
      start: controller => { body = controller; },
      pull: () => { entered = true; },
      cancel: () => { cancelled = true; },
    })));
    d.enqueue(def, ev());
    await until(() => entered);
    const closing = d.close();
    try {
      const elapsed = await Promise.race([closing.then(() => false), new Promise<boolean>(resolve => setTimeout(() => resolve(true), 100))]);
      expect(elapsed).toBe(false);
      expect(cancelled).toBe(true);
    } finally {
      if (!cancelled) body.close();
      await closing;
    }
  });

  it('stops waiting on retry delays when the dispatcher closes', async () => {
    let started = false;
    let release!: () => void;
    const delay = new Promise<void>(resolve => { release = resolve; });
    const { d } = make(status(503), { sleep: () => { started = true; return delay; } });
    d.enqueue(def, ev());
    await until(() => started);
    const closing = d.close();
    try {
      const elapsed = await Promise.race([closing.then(() => false), new Promise<boolean>(resolve => setTimeout(() => resolve(true), 100))]);
      expect(elapsed).toBe(false);
    } finally {
      release();
      await closing;
    }
    expect(d.stats().attempts).toBe(1);
  });
  it('aborts a hanging attempt, gives up after maxAttempts, and disables after repeated exhaustion', async () => {
    let aborted = 0;
    const disabledAt: Array<[string, number]> = [];
    const { d } = make(
      (_u, init) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => {
            aborted++;
            rej(new Error('aborted'));
          });
        }),
      { timeoutMs: 5, maxAttempts: 2, disableAfter: 2, now: () => 1234, onDisable: (id, at) => disabledAt.push([id, at]) },
    );
    d.enqueue(def, ev());
    d.enqueue(def, ev());
    await until(() => d.isDisabled('wh1'));
    expect(d.stats()).toMatchObject({ attempts: 4, failed: 2, delivered: 0 });
    expect(aborted).toBe(4);
    expect(disabledAt).toEqual([['wh1', 1234]]);
    await d.close();
  });
});

describe('disable after consecutive failures', () => {
  it('disables after 3 failed deliveries and then drops new events without sending', async () => {
    let calls = 0;
    const disabled: string[] = [];
    const { d } = make(async () => {
      calls++;
      return new Response(null, { status: 500 });
    }, { maxAttempts: 1, onDisable: (id) => disabled.push(id) });
    for (let i = 0; i < 3; i++) d.enqueue(def, ev());
    await until(() => d.isDisabled('wh1'));
    expect(d.stats().failed).toBe(3);
    expect(disabled).toEqual(['wh1']);
    d.enqueue(def, ev());
    expect(calls).toBe(3);
    expect(d.stats().droppedInactive).toBe(1);
    await d.close();
  });

  it('a success resets the failure streak', async () => {
    const codes = [500, 200, 500, 500];
    let i = 0;
    const { d } = make(async () => new Response(null, { status: codes[i++] ?? 200 }), { maxAttempts: 1 });
    for (let k = 0; k < 4; k++) d.enqueue(def, ev());
    await until(() => d.stats().attempts === 4);
    await until(() => d.stats().failed === 3);
    expect(d.isDisabled('wh1')).toBe(false);
    await d.close();
  });

  it('refuses a definition that already carries disabledAtMs', async () => {
    const { d } = make(async () => ok());
    d.enqueue({ ...def, disabledAtMs: 1 }, ev());
    expect(d.stats()).toMatchObject({ attempts: 0, droppedInactive: 1 });
    await d.close();
  });
});

describe('rate limit', () => {
  it('admits 60 per minute by default and the window then resets', async () => {
    let t = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { d } = make(async () => {
      await gate;
      return ok();
    }, { now: () => t, queueCapacity: 500 });
    for (let i = 0; i < 61; i++) d.enqueue(def, ev());
    expect(d.stats().droppedRateLimited).toBe(1);
    t = 59_999;
    d.enqueue(def, ev());
    expect(d.stats().droppedRateLimited).toBe(2);
    t = 60_000;
    d.enqueue(def, ev());
    expect(d.stats().droppedRateLimited).toBe(2);
    release();
    await d.close();
  });

  it('honours a custom limit', async () => {
    const { d } = make(async () => ok(), { now: () => 0, rateLimit: { maxDeliveries: 2, perMs: 1000 } });
    for (let i = 0; i < 5; i++) d.enqueue(def, ev());
    expect(d.stats().droppedRateLimited).toBe(3);
    await d.close();
  });
});

describe('response body read', () => {
  it('reads at most about 64 KiB of an endless body, then cancels it', async () => {
    const chunk = new Uint8Array(16 * 1024);
    let pulled = 0;
    let cancelled = false;
    const { d } = make(async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            pulled += chunk.byteLength;
            c.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200 },
      ),
    );
    d.enqueue(def, ev());
    await until(() => d.stats().delivered === 1);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(64 * 1024 + 3 * chunk.byteLength);
    await d.close();
  });

  it('an unreadable body does not change a 2xx outcome', async () => {
    const { d } = make(async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            c.error(new Error('broken'));
          },
        }),
        { status: 200 },
      ),
    );
    d.enqueue(def, ev());
    await until(() => d.stats().delivered === 1);
    await d.close();
  });
});

describe('close', () => {
  it('aborts an in-flight attempt and stops retrying', async () => {
    const { d } = make(
      (_u, init) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new Error('aborted')));
        }),
      { timeoutMs: 60_000 },
    );
    d.enqueue(def, ev());
    await until(() => d.stats().attempts === 1);
    await d.close();
    expect(d.stats().attempts).toBe(1);
    expect(d.stats().delivered).toBe(0);
  });
});
