import { request } from 'node:http';
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Registry } from '../src/registry.js';
import { formatSseEvent, openSse, parseLastEventId } from '../src/sse.js';
import { send, startHarness } from './helpers.js';
import type { Harness } from './helpers.js';

let h: Harness | undefined;
const open: IncomingMessage[] = [];
afterEach(async () => {
  for (const r of open.splice(0)) r.destroy();
  await h?.close();
  h = undefined;
});

interface Stream {
  res: IncomingMessage;
  text(): string;
  waitFor(s: string): Promise<void>;
}

function connect(port: number, id: string, headers: Record<string, string> = {}): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: `/api/sandbox/${id}/events`, headers }, (res) => {
      open.push(res);
      let buf = '';
      const waiters: { s: string; fn: () => void }[] = [];
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        buf += c;
        for (const w of [...waiters]) {
          if (buf.includes(w.s)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.fn();
          }
        }
      });
      resolve({
        res,
        text: () => buf,
        waitFor: (s) =>
          buf.includes(s)
            ? Promise.resolve()
            : new Promise<void>((r) => {
                waiters.push({ s, fn: r });
              }),
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function create(port: number): Promise<string> {
  return (JSON.parse((await send(port, 'POST', '/api/sandbox')).text) as { id: string }).id;
}

describe('sse', () => {
  it('ends replay when the output buffer is already full', () => {
    const unsubscribe = vi.fn();
    const req = { headers: {} } as IncomingMessage;
    const res = {
      writableLength: 256 * 1024,
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn(),
      destroy: vi.fn(() => { res.destroyed = true; }),
    };
    const registry = {
      subscribe: (_id: string, _after: number, sendEvent: (event: { id: number; type: string; data: unknown }) => void) => {
        sendEvent({ id: 1, type: 'trace', data: { status: 'ready' } });
        return unsubscribe;
      },
    };
    const stop = openSse(req, res as unknown as ServerResponse, registry as unknown as Registry,
      'id', { keepAliveMs: 1000 });

    expect(res.destroy).toHaveBeenCalledTimes(1);
    expect(res.write).not.toHaveBeenCalled();
    stop?.();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('formats events and parses Last-Event-ID', () => {
    expect(formatSseEvent({ id: 3, type: 'trace', data: { a: 1 } })).toBe('id: 3\nevent: trace\ndata: {"a":1}\n\n');
    expect(parseLastEventId('7')).toBe(7);
    expect(parseLastEventId('x')).toBe(0);
    expect(parseLastEventId(undefined)).toBe(0);
  });

  it('streams live events with headers, then replays after Last-Event-ID', async () => {
    h = await startHarness();
    const id = await create(h.port);
    const s = await connect(h.port, id);
    expect(s.res.statusCode).toBe(200);
    expect(s.res.headers['content-type']).toBe('text/event-stream');
    expect(s.res.headers['cache-control']).toBe('no-store');
    expect(s.res.headers['x-content-type-options']).toBe('nosniff');
    expect(s.res.headers['content-security-policy']).toContain("default-src 'self'");
    await send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    await s.waitFor('event: run_finished');
    expect(s.text()).toContain('id: 1\nevent: run_started\ndata: {"scenario":"alpha"}\n\n');
    expect(s.text()).toContain('id: 2\nevent: run_finished\n');

    const replay = await connect(h.port, id, { 'Last-Event-ID': '1' });
    await replay.waitFor('event: run_finished');
    expect(replay.text()).not.toContain('event: run_started');
    expect(replay.text()).toContain('id: 2\nevent: run_finished');
  });

  it('sends keep-alive comments without extending the TTL, and unsubscribes on disconnect', async () => {
    h = await startHarness({ ttlMs: 1000 });
    const id = await create(h.port);
    const s = await connect(h.port, id);
    await s.waitFor(': keep-alive');
    h.clock.t += 5000; // keep-alives happen in real time but the registry clock is ours
    s.res.destroy();
    await new Promise((r) => setTimeout(r, 60));
    const r = await send(h.port, 'POST', `/api/sandbox/${id}/scenario/alpha`);
    expect(r.status).toBe(404); // expired: keep-alive did not refresh lastActive
  });

  it('removes the subscription when the client disconnects', async () => {
    h = await startHarness();
    const id = await create(h.port);
    const streams: Stream[] = [];
    for (let i = 0; i < 5; i++) streams.push(await connect(h.port, id));
    const sixth = await send(h.port, 'GET', `/api/sandbox/${id}/events`);
    expect(sixth.status).toBe(429);
    streams[0]?.res.destroy();
    await new Promise((r) => setTimeout(r, 80));
    const again = await connect(h.port, id);
    expect(again.res.statusCode).toBe(200);
  });

  it('ends a connected stream when its sandbox expires', async () => {
    h = await startHarness({ ttlMs: 1000 });
    const id = await create(h.port);
    const stream = await connect(h.port, id);
    const closed = once(stream.res, 'end', { signal: AbortSignal.timeout(1000) });
    h.clock.t += 1000;
    await create(h.port); // Registry creation sweeps expired sandboxes.
    await closed;
    expect(stream.res.complete).toBe(true);
  });
});
