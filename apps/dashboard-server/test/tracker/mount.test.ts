import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryTrackerStore } from '@uninvited/gateway/hosted';
import { send as rawSend, startHarness } from '../helpers.js';
import type { Harness } from '../helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const HOST = { Host: '127.0.0.1' };

describe('tracker routes mounted', () => {
  it('answers with the disabled empty state when no tracker is configured', async () => {
    h = await startHarness();
    const page = await send(h, 'GET', '/tracker');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.text).toContain('tracker is disabled');
    const rss = await send(h, 'GET', '/tracker.rss');
    expect(rss.status).toBe(200);
    expect(rss.headers['content-type']).toBe('application/rss+xml; charset=utf-8');
    expect(rss.text).toContain('<channel>');
    expect(rss.text).not.toContain('<item>');
    const css = await send(h, 'GET', '/tracker.css');
    expect(css.status).toBe(200);
    expect(css.headers['content-type']).toBe('text/css; charset=utf-8');
  });

  it('reports tracker presence on the hosted status endpoint', async () => {
    h = await startHarness();
    expect((await send(h, 'GET', '/api/hosted/status')).text).toContain('"tracker":false');
    await h.close();
    h = await startHarness({ app: { tracker: { servers: [], store: createMemoryTrackerStore() } } });
    expect((await send(h, 'GET', '/api/hosted/status')).text).toContain('"tracker":false');
    await h.close();
    h = await startHarness({ app: { tracker: { servers: [{ alias: 'demo' }], store: createMemoryTrackerStore() } } });
    expect((await send(h, 'GET', '/api/hosted/status')).text).toContain('"tracker":true');
  });

  it('renders stored history and absolute feed links from the Host header', async () => {
    const store = createMemoryTrackerStore();
    await store.appendHistory('demo', {
      atMs: 1_700_000_000_000,
      kind: 'change',
      snapshot: [{ name: 'read', fingerprint: 'abc' }],
      toolsAdded: ['read'],
      toolsRemoved: [],
      toolsChanged: [],
    });
    h = await startHarness({ app: { tracker: { servers: [{ alias: 'demo' }], store } } });
    const page = await send(h, 'GET', '/tracker');
    expect(page.text).toContain('+ added: read');
    const rss = await send(h, 'GET', '/tracker.rss');
    expect(rss.text).toContain('<item>');
    expect(rss.text).toContain(`<link>http://127.0.0.1/tracker</link>`);
  });

  it('sets security and cache headers, and HEAD has no body', async () => {
    h = await startHarness();
    const r = await send(h, 'HEAD', '/tracker');
    expect(r.status).toBe(200);
    expect(r.text).toBe('');
    expect(r.headers['content-security-policy']).toContain("default-src 'self'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('public, max-age=60');
  });

  it('rejects other methods with 405 and a foreign Host with 403', async () => {
    h = await startHarness();
    const post = await send(h, 'POST', '/tracker.rss');
    expect(post.status).toBe(405);
    expect(post.headers['allow']).toBe('GET, HEAD');
    const bad = await send(h, 'GET', '/tracker', { Host: 'evil.example' });
    expect(bad.status).toBe(403);
  });

  it('rate limits like other public routes', async () => {
    h = await startHarness();
    let last = 200;
    for (let i = 0; i < 40; i++) last = (await send(h, 'GET', '/tracker.css')).status;
    expect(last).toBe(429);
  });
});

function send(harness: Harness, method: string, path: string, headers: Record<string, string> = HOST) {
  return rawSend(harness.port, method, path, headers);
}
