import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { checkHostAndOrigin, isAcceptedHost } from '../../src/console/guard.js';
import { BodyError, checkBodyHeaders, readJsonBody, setSecurityHeaders } from '../../src/console/http.js';

describe('guard', () => {
  it('accepts the three loopback names with the bound port only', () => {
    for (const h of ['127.0.0.1:5000', 'localhost:5000', '[::1]:5000', 'LOCALHOST:5000']) {
      expect(isAcceptedHost(h, 5000), h).toBe(true);
    }
    for (const h of ['127.0.0.1:5001', '127.0.0.1', 'evil.test:5000', 'u@127.0.0.1:5000', 'localhost.:5000', '', '[::1', '127.0.0.1:5000 ']) {
      expect(isAcceptedHost(h, 5000), h).toBe(false);
    }
    expect(isAcceptedHost(undefined, 5000)).toBe(false);
  });

  it('checks Origin when present', () => {
    const host = '127.0.0.1:5000';
    expect(checkHostAndOrigin({ host }, 5000)).toEqual({ ok: true });
    expect(checkHostAndOrigin({ host, origin: 'http://localhost:5000' }, 5000)).toEqual({ ok: true });
    expect(checkHostAndOrigin({ host, origin: 'http://evil.test' }, 5000)).toEqual({ ok: false, reason: 'origin' });
    expect(checkHostAndOrigin({ host, origin: 'https://127.0.0.1:5000' }, 5000)).toEqual({ ok: false, reason: 'origin' });
    expect(checkHostAndOrigin({ host, origin: 'null' }, 5000)).toEqual({ ok: false, reason: 'origin' });
    expect(checkHostAndOrigin({ host: 'evil.test' }, 5000)).toEqual({ ok: false, reason: 'host' });
  });
});

describe('http limits and headers', () => {
  it('rejects oversize and non-JSON bodies from headers alone', () => {
    const big = { method: 'POST', headers: { 'content-length': String(64 * 1024 + 1), 'content-type': 'application/json' } };
    expect(() => checkBodyHeaders(big)).toThrow(BodyError);
    try {
      checkBodyHeaders(big);
    } catch (e) {
      expect((e as BodyError).status).toBe(413);
    }
    try {
      checkBodyHeaders({ method: 'POST', headers: { 'content-length': '2', 'content-type': 'text/plain' } });
      expect.unreachable();
    } catch (e) {
      expect((e as BodyError).status).toBe(415);
    }
    expect(() => checkBodyHeaders({ method: 'DELETE', headers: {} })).not.toThrow();
    expect(() => checkBodyHeaders({ method: 'GET', headers: {} })).not.toThrow();
    expect(() =>
      checkBodyHeaders({ method: 'POST', headers: { 'content-length': '2', 'content-type': 'application/json; charset=utf-8' } }),
    ).not.toThrow();
  });

  it('answers 413, 415, 400 and sets headers and no cookies on a real loopback server', async () => {
    const server = createServer((req, res) => {
      setSecurityHeaders(res, { api: true });
      readJsonBody(req).then(
        (body) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ body: body ?? null }));
        },
        (e: unknown) => {
          res.writeHead(e instanceof BodyError ? e.status : 500);
          res.end();
        },
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const json = { 'content-type': 'application/json' };
      const ok = await fetch(base, { method: 'POST', headers: json, body: '{"a":1}' });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ body: { a: 1 } });
      expect(ok.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
      expect(ok.headers.get('cache-control')).toBe('no-store');
      expect(ok.headers.get('set-cookie')).toBeNull();
      expect((await fetch(base, { method: 'POST', headers: json, body: 'x'.repeat(64 * 1024 + 1) })).status).toBe(413);
      expect((await fetch(base, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415);
      expect((await fetch(base, { method: 'POST', headers: json, body: '{nope' })).status).toBe(400);
      expect((await fetch(base, { method: 'DELETE' })).status).toBe(200);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
