import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLocalBackend } from '../../src/console/index.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';

function send(s: ConsoleServer, method: string, route: string, session: string | undefined, body?: unknown) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const headers: Record<string, string> = { Host: `127.0.0.1:${s.port}` };
    if (session) headers['Authorization'] = `Bearer ${session}`;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = request({ host: '127.0.0.1', port: s.port, method, path: route, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

let dir: string;
let server: ConsoleServer | undefined;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-wh-e2e-'));
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function boot() {
  const configPath = path.join(dir, 'uninvited.config.json');
  await writeFile(configPath, JSON.stringify({ version: 1, servers: [{ alias: 'seed', transport: 'http', url: 'http://127.0.0.1:9/mcp' }] }), 'utf8');
  const backend = await createLocalBackend({ configPath, keyDir: path.join(dir, 'keys') });
  server = await startConsoleServer({ backend, assetsDir: path.join(dir, 'no-assets'), log: () => {} });
  const ex = await send(server, 'POST', '/api/session', undefined, { secret: server.secret });
  return { s: server, session: (JSON.parse(ex.text) as { session: string }).session };
}

describe('local webhooks through the real console server', () => {
  it('create returns the secret once; list never does; delete removes it', async () => {
    const { s, session } = await boot();
    const body = { url: 'https://example.com/hook', format: 'discord', subscribedTypes: ['call_denied'] };
    const created = await send(s, 'POST', '/api/webhooks', session, body);
    expect(created.status).toBe(201);
    const { webhook, secret } = JSON.parse(created.text) as { webhook: { id: string }; secret: string };
    expect(secret).toMatch(/^whsec_/);
    const list = await send(s, 'GET', '/api/webhooks', session);
    expect(list.status).toBe(200);
    expect(list.text).toContain(webhook.id);
    expect(list.text).not.toContain(secret);
    expect(list.text).not.toContain('secretSealed');
    expect((await send(s, 'DELETE', `/api/webhooks/${webhook.id}`, session)).status).toBe(204);
    expect(JSON.parse((await send(s, 'GET', '/api/webhooks', session)).text)).toEqual([]);
    expect((await send(s, 'DELETE', `/api/webhooks/${webhook.id}`, session)).status).toBe(404);
  });

  it('a policy-denied URL returns 403 and stores nothing', async () => {
    const { s, session } = await boot();
    const r = await send(s, 'POST', '/api/webhooks', session, { url: 'http://example.com/h', format: 'generic', subscribedTypes: ['call_denied'] });
    expect(r.status).toBe(403);
    expect(JSON.parse(r.text)).toEqual({ error: 'policy_denied' });
    expect(JSON.parse((await send(s, 'GET', '/api/webhooks', session)).text)).toEqual([]);
    await expect(readFile(path.join(dir, '.uninvited', 'webhooks.json'), 'utf8')).rejects.toThrow();
  });
});
