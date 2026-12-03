import { afterEach, describe, expect, it } from 'vitest';
import { send, startHarness, traceOf } from './helpers.js';
import type { Harness, Reply } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function expectSecurityHeaders(r: Reply): void {
  expect(r.headers['content-security-policy']).toContain("default-src 'self'");
  expect(r.headers['x-content-type-options']).toBe('nosniff');
  expect(r.headers['referrer-policy']).toBe('no-referrer');
  expect(r.headers['x-frame-options']).toBe('DENY');
}

async function create(port: number): Promise<string> {
  const r = await send(port, 'POST', '/api/sandbox');
  expect(r.status).toBe(201);
  return (JSON.parse(r.text) as { id: string }).id;
}

describe('http app', () => {
  it('creates a sandbox with a 22-character ID, lists scenarios, and runs a scenario', async () => {
    h = await startHarness();
    const r = await send(h.port, 'POST', '/api/sandbox');
    expect(r.status).toBe(201);
    const id = (JSON.parse(r.text) as { id: string }).id;
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expectSecurityHeaders(r);
    expect(r.headers['cache-control']).toBe('no-store');

    const list = await send(h.port, 'GET', '/api/scenarios');
    expect(list.status).toBe(200);
    expect(JSON.parse(list.text)).toEqual([
      { name: 'alpha', title: 'Alpha' },
      { name: 'beta', title: 'Beta' },
    ]);

    const run = await send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    expect(run.status).toBe(200);
    expect(JSON.parse(run.text)).toEqual(traceOf('alpha'));
    expectSecurityHeaders(run);

    const reset = await send(h.port, 'POST', `/api/sandbox/${id}/reset`);
    expect(reset.status).toBe(204);
  });

  it('answers 404 for unknown scenarios and for unknown, malformed, and expired IDs with the same body', async () => {
    h = await startHarness({ ttlMs: 1000 });
    const id = await create(h.port);
    const unknown = await send(h.port, 'POST', `/api/sandbox/${id}/scenario/nope`);
    expect(unknown.status).toBe(404);
    expect(JSON.parse(unknown.text)).toEqual({ error: 'unknown_scenario' });
    expectSecurityHeaders(unknown);

    const bad = await send(h.port, 'POST', `/api/sandbox/${'x'.repeat(22)}/scenario/alpha`);
    const malformed = await send(h.port, 'POST', '/api/sandbox/short/scenario/alpha');
    h.clock.t += 5000;
    const expired = await send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    for (const r of [bad, malformed, expired]) {
      expect(r.status).toBe(404);
      expect(r.text).toBe(bad.text);
    }
    expect(JSON.parse(bad.text)).toEqual({ error: 'not_found' });
    const ev = await send(h.port, 'GET', `/api/sandbox/${id}/events`);
    expect(ev.status).toBe(404);
  });

  it('answers 409 busy for a second run in one sandbox and 504 run_timeout', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    h = await startHarness({
      runner: async (name) => {
        started();
        await gate;
        return traceOf(name);
      },
    });
    const id = await create(h.port);
    const first = send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    await startedP;
    const second = await send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    expect(second.status).toBe(409);
    expect(JSON.parse(second.text)).toEqual({ error: 'busy' });
    const reset = await send(h.port, 'POST', `/api/sandbox/${id}/reset`);
    expect(reset.status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });

  it('answers 504 run_timeout when the runner is too slow', async () => {
    h = await startHarness({ runTimeoutMs: 30, runner: () => new Promise(() => undefined) });
    const id = await create(h.port);
    const r = await send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    expect(r.status).toBe(504);
    expect(JSON.parse(r.text)).toEqual({ error: 'run_timeout' });
  });

  it('keeps total and per-sandbox run capacity reserved until timed-out work settles', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    h = await startHarness({
      runTimeoutMs: 25,
      app: { maxActiveRuns: 1 },
      runner: async name => {
        if (name === 'alpha') await pending;
        return { scenario: name, title: name, steps: [], allowed: 0, denied: 0 };
      },
    });
    const { id: first } = JSON.parse((await send(h.port, 'POST', '/api/sandbox')).text);
    const { id: second } = JSON.parse((await send(h.port, 'POST', '/api/sandbox')).text);
    try {
      expect((await send(h.port, 'POST', `/api/sandbox/${first}/scenario/alpha`)).status).toBe(504);
      expect(await h.registry.reset(first)).toBe('busy');
      expect((await send(h.port, 'POST', `/api/sandbox/${second}/scenario/beta`)).status).toBe(503);
    } finally {
      finish();
    }
    expect((await send(h.port, 'POST', `/api/sandbox/${second}/scenario/beta`)).status).toBe(200);
  });

  it('answers 503 capacity when the sandbox cap is reached', async () => {
    h = await startHarness({ maxSandboxes: 1 });
    await create(h.port);
    const r = await send(h.port, 'POST', '/api/sandbox');
    expect(r.status).toBe(503);
    expect(JSON.parse(r.text)).toEqual({ error: 'capacity' });
    expectSecurityHeaders(r);
  });

  it('allows at most 4 runs at once across sandboxes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let running = 0;
    h = await startHarness({
      runner: async (name) => {
        running++;
        await gate;
        return traceOf(name);
      },
    });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await create(h.port));
    const runs = ids.slice(0, 4).map((id) => send(h!.port, 'POST', `/api/sandbox/${id}/scenario/alpha`));
    while (running < 4) await new Promise((r) => setTimeout(r, 5));
    const fifth = await send(h.port, 'POST', `/api/sandbox/${ids[4]}/scenario/alpha`);
    expect(fifth.status).toBe(503);
    expect(JSON.parse(fifth.text)).toEqual({ error: 'busy' });
    release();
    for (const r of await Promise.all(runs)) expect(r.status).toBe(200);
  });

  it('rejects a bad Host and a bad Origin, but serves /healthz for any Host', async () => {
    h = await startHarness();
    const badHost = await send(h.port, 'GET', '/api/scenarios', { Host: 'evil.example' });
    expect(badHost.status).toBe(403);
    expect(JSON.parse(badHost.text)).toEqual({ error: 'host_not_allowed' });
    expectSecurityHeaders(badHost);
    const badOrigin = await send(h.port, 'POST', '/api/sandbox', { Origin: 'http://evil.example' });
    expect(badOrigin.status).toBe(403);
    expect(JSON.parse(badOrigin.text)).toEqual({ error: 'origin_not_allowed' });
    const okOrigin = await send(h.port, 'POST', '/api/sandbox', { Origin: `http://127.0.0.1:${h.port}` });
    expect(okOrigin.status).toBe(201);
    const health = await send(h.port, 'GET', '/healthz', { Host: 'anything.internal' });
    expect(health.status).toBe(200);
    expect(health.text).toBe('ok');
  });

  it('answers 405 with Allow, 413 for large bodies, and 429 with Retry-After', async () => {
    h = await startHarness();
    const m = await send(h.port, 'GET', '/api/sandbox');
    expect(m.status).toBe(405);
    expect(m.headers['allow']).toBe('POST');
    expectSecurityHeaders(m);
    const post = await send(h.port, 'POST', '/');
    expect(post.status).toBe(405);

    const big = await send(h.port, 'POST', '/api/sandbox', {}, Buffer.alloc(5000, 97));
    expect(big.status).toBe(413);
    expect(JSON.parse(big.text)).toEqual({ error: 'payload_too_large' });
  });

  it('rate limits sandbox creation', async () => {
    h = await startHarness();
    const statuses: number[] = [];
    let last!: Reply;
    for (let i = 0; i < 6; i++) {
      last = await send(h.port, 'POST', '/api/sandbox');
      statuses.push(last.status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
    expect(Number(last.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(last.text)).toEqual({ error: 'rate_limited' });
    expectSecurityHeaders(last);
  });

  it('serves static files and refuses traversal', async () => {
    h = await startHarness();
    const index = await send(h.port, 'GET', '/');
    expect(index.status).toBe(200);
    expect(index.headers['content-type']).toContain('text/html');
    expect(index.text).toContain('<title>t</title>');
    expectSecurityHeaders(index);
    for (const p of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/..%2f..%2fsecret.txt', '/%2e%2e%5csecret.txt', '/nope.js']) {
      const r = await send(h.port, 'GET', p);
      expect(r.status, p).toBe(404);
      expect(r.text).not.toContain('secret');
    }
  });

  it('keeps two sandboxes apart', async () => {
    h = await startHarness({
      runner: async (name, o) => {
        o.onStep?.({ index: 0, op: 'call', label: name, reasons: [], audit: [] });
        return traceOf(`${name}`);
      },
    });
    const a = await create(h.port);
    const b = await create(h.port);
    const seen: string[] = [];
    const unsub = h.registry.subscribe(b, 0, (e) => seen.push(e.type));
    const ra = await send(h.port, 'POST', `/api/sandbox/${a}/scenario/alpha`);
    const rb = await send(h.port, 'POST', `/api/sandbox/${b}/scenario/beta`);
    expect(JSON.parse(ra.text).scenario).toBe('alpha');
    expect(JSON.parse(rb.text).scenario).toBe('beta');
    // b's subscriber saw exactly one run (3 events: started, trace, finished), none from a
    expect(seen).toEqual(['run_started', 'trace', 'run_finished']);
    unsub?.();
  });

  it('logs one line per request with at most 6 characters of the sandbox ID', async () => {
    h = await startHarness();
    const id = await create(h.port);
    await send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    await new Promise((r) => setTimeout(r, 30));
    expect(h.logs).toHaveLength(2);
    expect(h.logs.join('\n')).not.toContain(id);
    expect(h.logs[1]).toContain(id.slice(0, 6));
    expect(JSON.parse(h.logs[1] as string)).toMatchObject({ method: 'POST', status: 200 });
  });
});
