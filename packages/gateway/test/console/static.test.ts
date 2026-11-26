import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setSecurityHeaders } from '../../src/console/http.js';
import { NOT_BUILT_TEXT, assetsBuilt, resolveStaticPath, serveNotBuilt, serveStatic } from '../../src/console/static.js';

let dir: string;
let root: string;
let base: string;
let server: ReturnType<typeof createServer>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'console-static-'));
  root = join(dir, 'console-ui');
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'console.html'), '<!doctype html><title>c</title>');
  writeFileSync(join(root, 'assets', 'a.js'), 'export {}');
  writeFileSync(join(dir, 'secret.txt'), 'outside');
  try {
    symlinkSync(join(dir, 'secret.txt'), join(root, 'link.txt'));
  } catch {
    // symlinks may need privileges on Windows; the test below tolerates absence
  }
  server = createServer((req, res) => {
    setSecurityHeaders(res, { api: false });
    const path = (req.url ?? '/').split('?')[0] as string;
    serveStatic(root, path, req.method === 'HEAD', res).then((ok) => {
      if (!ok) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

describe('static files', () => {
  it('serves the index and assets with security headers', async () => {
    const r = await fetch(`${base}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('set-cookie')).toBeNull();
    const js = await fetch(`${base}/assets/a.js`);
    expect(js.headers.get('content-type')).toContain('text/javascript');
  });

  it('rejects traversal in every encoding', async () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt', '/%00', '/%zz', '/assets/%2e%2e/%2e%2e/secret.txt']) {
      expect(resolveStaticPath(root, p), p).toBeUndefined();
    }
    for (const p of ['/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/', '/missing.js']) {
      expect((await fetch(`${base}${p}`)).status, p).toBe(404);
    }
  });

  it('does not follow a symlink out of the directory', async () => {
    expect((await fetch(`${base}/link.txt`)).status).toBe(404);
  });

  it('reports a missing asset directory and serves plain text', async () => {
    expect(await assetsBuilt(root)).toBe(true);
    expect(await assetsBuilt(join(dir, 'nope'))).toBe(false);
    const s = createServer((_req, res) => serveNotBuilt(false, res));
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    try {
      const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/`);
      expect(await r.text()).toBe(NOT_BUILT_TEXT);
      expect(r.headers.get('content-type')).toContain('text/plain');
    } finally {
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    }
  });
});
