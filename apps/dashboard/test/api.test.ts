import { describe, expect, it } from 'vitest';
import { ApiError, createApi, type EventSourceLike } from '../src/api';

type Call = { url: string; method: string | undefined };

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Call[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method });
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

class FakeES implements EventSourceLike {
  static last: FakeES;
  listeners = new Map<string, (ev: { data: string; lastEventId?: string }) => void>();
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeES.last = this;
  }
  addEventListener(type: string, l: (ev: { data: string; lastEventId?: string }) => void) {
    this.listeners.set(type, l);
  }
  close() {
    this.closed = true;
  }
}

describe('createApi', () => {
  it('uses the right paths and methods', async () => {
    const { fn, calls } = fakeFetch(200, { id: 'abc' });
    const api = createApi({ fetch: fn });
    expect(await api.createSandbox()).toBe('abc');
    await api.runScenario('abc', 'path-traversal');
    await api.scenarios();
    expect(calls).toEqual([
      { url: '/api/sandbox', method: 'POST' },
      { url: '/api/sandbox/abc/scenario/path-traversal', method: 'POST' },
      { url: '/api/scenarios', method: 'GET' },
    ]);
  });

  it('reset posts and accepts 204', async () => {
    const { fn, calls } = fakeFetch(204, null);
    await createApi({ fetch: fn }).reset('abc');
    expect(calls).toEqual([{ url: '/api/sandbox/abc/reset', method: 'POST' }]);
  });

  it('throws ApiError with status for 404', async () => {
    const { fn } = fakeFetch(404, { error: 'not_found' });
    const err = await createApi({ fetch: fn }).reset('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: 'not_found' });
    expect((err as ApiError).retryAfter).toBeUndefined();
  });

  it('carries Retry-After seconds for 429', async () => {
    const { fn } = fakeFetch(429, { error: 'rate_limited' }, { 'Retry-After': '17' });
    const err = await createApi({ fetch: fn }).createSandbox().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 429, retryAfter: 17 });
  });

  it('parses events, reports errors, and closes', () => {
    const api = createApi({ EventSource: FakeES });
    const got: unknown[] = [];
    let errors = 0;
    const close = api.openEvents('abc', (e) => got.push(e), () => errors++);
    const es = FakeES.last;
    expect(es.url).toBe('/api/sandbox/abc/events');
    es.listeners.get('reset')?.({ data: '{"a":1}', lastEventId: '7' });
    expect(got).toEqual([{ id: 7, type: 'reset', data: { a: 1 } }]);
    es.listeners.get('trace')?.({ data: 'not json', lastEventId: '8' });
    es.onerror?.({});
    expect(errors).toBe(2);
    close();
    expect(es.closed).toBe(true);
  });
});
