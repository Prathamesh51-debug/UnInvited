import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConsoleBackend } from '../../src/console/backend.js';
import { statusForCode } from '../../src/console/routes.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';
import { ConsoleError } from '../../src/console/types.js';

function send(s: ConsoleServer, method: string, path: string, session: string | undefined, body?: unknown) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const headers: Record<string, string> = { Host: `127.0.0.1:${s.port}` };
    if (session) headers['Authorization'] = `Bearer ${session}`;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = request({ host: '127.0.0.1', port: s.port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const SECRET = 'WEBHOOK-SECRET-ONCE';
const view = { id: 'w1', url: 'https://example.com/h', format: 'generic', subscribedTypes: ['tool_changed'], createdAtMs: 1 };

let server: ConsoleServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function boot(fail?: ConsoleError) {
  const calls: Array<[string, unknown[]]> = [];
  const rec =
    (name: string, result: unknown) =>
    async (...args: unknown[]) => {
      calls.push([name, args]);
      if (fail) throw fail;
      return result;
    };
  const backend = {
    listWebhooks: rec('listWebhooks', [view]),
    createWebhook: rec('createWebhook', { webhook: view, secret: SECRET }),
    removeWebhook: rec('removeWebhook', undefined),
  } as unknown as ConsoleBackend;
  server = await startConsoleServer({
    backend,
    assetsDir: fileURLToPath(new URL('./does-not-exist/', import.meta.url)),
    log: () => {},
  });
  const ex = await send(server, 'POST', '/api/session', undefined, { secret: server.secret });
  return { s: server, session: (JSON.parse(ex.text) as { session: string }).session, calls };
}

describe('webhook routes', () => {
  it('lists, creates (201 with the secret), and removes (204)', async () => {
    const { s, session, calls } = await boot();
    const body = { url: 'https://example.com/h', format: 'slack', subscribedTypes: ['tool_changed', 'call_denied'] };
    expect((await send(s, 'GET', '/api/webhooks', session)).status).toBe(200);
    const created = await send(s, 'POST', '/api/webhooks', session, body);
    expect(created.status).toBe(201);
    expect(JSON.parse(created.text)).toEqual({ webhook: view, secret: SECRET });
    expect((await send(s, 'DELETE', '/api/webhooks/w%201', session)).status).toBe(204);
    expect(calls.map((c) => c[0])).toEqual(['listWebhooks', 'createWebhook', 'removeWebhook']);
    expect(calls[1]?.[1]).toEqual([body]);
    expect(calls[2]?.[1]).toEqual(['w 1']);
  });

  it('rejects malformed create bodies without calling the backend', async () => {
    const { s, session, calls } = await boot();
    const ok = { url: 'https://example.com/h', format: 'generic', subscribedTypes: ['tool_changed'] };
    for (const b of [
      [],
      {},
      { ...ok, extra: 1 },
      { ...ok, url: '' },
      { ...ok, url: 5 },
      { ...ok, format: 'teams' },
      { ...ok, subscribedTypes: [] },
      { ...ok, subscribedTypes: 'tool_changed' },
      { ...ok, subscribedTypes: ['nope'] },
      { ...ok, subscribedTypes: ['tool_changed', 'tool_changed'] },
      { url: ok.url, format: ok.format },
    ]) {
      const r = await send(s, 'POST', '/api/webhooks', session, b);
      expect([JSON.stringify(b), r.status, JSON.parse(r.text)]).toEqual([JSON.stringify(b), 400, { error: 'invalid_input' }]);
    }
    expect(calls).toEqual([]);
  });

  it('maps backend codes through the status table and never echoes the secret on errors', async () => {
    for (const code of ['policy_denied', 'too_many', 'not_found', 'invalid_input'] as const) {
      const { s, session } = await boot(new ConsoleError(code));
      const r = await send(s, 'POST', '/api/webhooks', session, { url: 'https://x.example/', format: 'generic', subscribedTypes: ['call_denied'] });
      expect(r.status).toBe(statusForCode(code));
      expect(r.text).toBe(JSON.stringify({ error: code }));
      await server?.close();
      server = undefined;
    }
    expect([statusForCode('policy_denied'), statusForCode('too_many'), statusForCode('not_found')]).toEqual([403, 429, 404]);
  });

  it('requires a session', async () => {
    const { s } = await boot();
    for (const [m, p] of [['GET', '/api/webhooks'], ['POST', '/api/webhooks'], ['DELETE', '/api/webhooks/w1']] as const) {
      expect((await send(s, m, p, undefined)).status).toBe(401);
    }
  });
});
