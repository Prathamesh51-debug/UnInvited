import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority } from '@uninvited/authority';
import { createMemoryWorkspaceStore } from '@uninvited/gateway/hosted';
import { loadServerConfig } from '../src/config.js';
import { createDemoUpstream } from '../src/hosted/demo.js';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScenarioTrace } from '@uninvited/scenarios/trace';
import { runSmoke } from '../../../scripts/smoke-lib.mjs';
import { startHarness } from './helpers.js';
import type { Harness } from './helpers.js';

const SMOKE_CLI = fileURLToPath(new URL('../../../scripts/smoke.mjs', import.meta.url));
const FIVE = ['path-traversal', 'a', 'b', 'c', 'd'].map((name) => ({ name, title: name }));

const denyTrace = (name: string): ScenarioTrace =>
  ({
    scenario: name,
    title: name,
    steps: [{ verdict: 'DENY' }],
    allowed: 0,
    denied: 1,
  }) as unknown as ScenarioTrace;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function harness(runner?: (name: string) => Promise<ScenarioTrace>): Promise<Harness> {
  const h = await startHarness({ scenarios: FIVE, runner: runner ?? (async (n) => denyTrace(n)) });
  cleanups.push(() => h.close());
  return h;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function stub(handler: Handler): Promise<string> {
  const server: Server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

interface Options {
  healthzStatus?: number;
  watchStatus?: number;
  csp?: boolean;
  scenarios?: string[];
  verdict?: string;
}

/** A stub that behaves like the dashboard unless an option breaks one part. */
function good(o: Options = {}): Handler {
  const names = o.scenarios ?? FIVE.map((s) => s.name);
  return (req, res) => {
    const url = req.url ?? '';
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url === '/healthz') return void json(o.healthzStatus ?? 200, { ok: true });
    if (url === '/watch') {
      res.writeHead(o.watchStatus ?? 200, { 'content-type': 'text/html' });
      return void res.end('<title>w</title>');
    }
    if (url === '/') {
      const headers: Record<string, string> = { 'content-type': 'text/html', 'x-content-type-options': 'nosniff' };
      if (o.csp !== false) headers['content-security-policy'] = "default-src 'self'";
      res.writeHead(200, headers);
      return void res.end('<title>t</title>');
    }
    if (url === '/api/scenarios') return json(200, names.map((name) => ({ name, title: name })));
    if (req.method === 'POST' && url === '/api/sandbox') return json(201, { id: 'abc' });
    if (req.method === 'POST' && url.startsWith('/api/sandbox/abc/scenario/')) {
      return json(200, { steps: [{ verdict: o.verdict ?? 'DENY' }] });
    }
    json(404, {});
  };
}

const byName = (results: { name: string; ok: boolean; detail: string }[], name: string) =>
  results.find((r) => r.name === name);

function runCli(args: string[]): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SMOKE_CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout }));
  });
}

describe('runSmoke against the real dashboard app', () => {
  it('passes every non-hosted check, so the harness accepts the Origin the script sends', async () => {
    const h = await harness();
    const results = await runSmoke(`http://127.0.0.1:${h.port}`);
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ['healthz', true],
      ['root', true],
      ['watch', true],
      ['scenarios', true],
      ['run', true],
      ['hosted-status', true],
    ]);
  });
});

describe('runSmoke against stub servers', () => {
  it('fails healthz on 500 and still runs the other checks', async () => {
    const url = await stub(good({ healthzStatus: 500 }));
    const results = await runSmoke(url);
    expect(byName(results, 'healthz')).toMatchObject({ ok: false, detail: 'status 500' });
    expect(results).toHaveLength(6);
    expect(results.filter((r) => r.ok).map((r) => r.name)).toEqual(['root', 'watch', 'scenarios', 'run', 'hosted-status']);
  });

  it('fails watch when /watch is missing', async () => {
    const results = await runSmoke(await stub(good({ watchStatus: 404 })));
    expect(byName(results, 'watch')).toMatchObject({ ok: false, detail: 'status 404' });
  });

  it('fails root when the CSP header is missing', async () => {
    const results = await runSmoke(await stub(good({ csp: false })));
    expect(byName(results, 'root')).toMatchObject({ ok: false, detail: 'missing content-security-policy' });
  });

  it('fails scenarios when only 4 are listed', async () => {
    const results = await runSmoke(await stub(good({ scenarios: ['path-traversal', 'a', 'b', 'c'] })));
    expect(byName(results, 'scenarios')?.ok).toBe(false);
  });

  it('fails scenarios when path-traversal is not listed', async () => {
    const results = await runSmoke(await stub(good({ scenarios: ['w', 'x', 'y', 'z', 'a'] })));
    expect(byName(results, 'scenarios')).toMatchObject({ ok: false, detail: 'path-traversal not listed' });
  });

  it('fails run when the trace has no DENY step', async () => {
    const results = await runSmoke(await stub(good({ verdict: 'ALLOW' })));
    expect(byName(results, 'run')).toMatchObject({ ok: false, detail: 'no DENY step in trace' });
  });

  it('times out every check against a server that never answers', async () => {
    const url = await stub(() => {
      /* never respond */
    });
    const results = await runSmoke(url, { timeoutMs: 200 });
    expect(results).toHaveLength(6);
    expect(results.every((r) => !r.ok && r.detail === 'timeout')).toBe(true);
  });
});

describe('runSmoke against a hosted-mode server', () => {
  const MASTER = Buffer.alloc(32, 9).toString('base64');

  async function hostedHarness(): Promise<Harness> {
    const dir = await mkdtemp(join(tmpdir(), 'smoke-hosted-'));
    const dist = join(dir, 'dist');
    await mkdir(dist, { recursive: true });
    await writeFile(join(dist, 'index.html'), '<!doctype html><title>watch</title>');
    await writeFile(join(dist, 'app.html'), '<!doctype html><title>hosted</title>');
    const config = loadServerConfig({
      HOST: '127.0.0.1',
      ALLOWED_HOSTS: '127.0.0.1',
      DASHBOARD_DIST: dist,
      SANDBOX_DIR: join(dir, 'sandboxes'),
      HOSTED_MODE: '1',
      UNINVITED_MASTER_KEY: MASTER,
    });
    const h = await startHarness({
      scenarios: FIVE,
      runner: async (n) => denyTrace(n),
      app: {
        config,
        hostedSweepMs: 0,
        hosted: { store: createMemoryWorkspaceStore(), authority: await createAuthority(), demo: createDemoUpstream() },
      },
    });
    h.clock.t = Date.now();
    cleanups.push(async () => {
      await h.close();
      await rm(dir, { recursive: true, force: true });
    });
    return h;
  }

  it('runs the hosted flow, allows one call and denies one, and prints no key or token', async () => {
    const h = await hostedHarness();
    const results = await runSmoke(`http://127.0.0.1:${h.port}`);
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ['healthz', true],
      ['root', true],
      ['watch', true],
      ['scenarios', true],
      ['run', true],
      ['hosted-status', true],
      ['hosted-create', true],
      ['hosted-demo', true],
      ['hosted-approve', true],
      ['hosted-map', true],
      ['hosted-invite', true],
      ['hosted-call-allowed', true],
      ['hosted-call-denied', true],
    ]);
    expect(JSON.stringify(results)).not.toMatch(/uiw1\./);
  });

  it('skips the hosted flow when the status says not hosted', async () => {
    const url = await stub((req, res) => {
      if (req.url === '/api/hosted/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end('{"hosted":false}');
      }
      good()(req, res);
    });
    const results = await runSmoke(url);
    expect(results.at(-1)).toMatchObject({ name: 'hosted-status', ok: true, detail: 'not hosted' });
    expect(results).toHaveLength(6);
  });

  it('fails the later steps without leaking when workspace creation fails', async () => {
    const url = await stub((req, res) => {
      if (req.url === '/api/hosted/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end('{"hosted":true}');
      }
      if (req.url === '/api/workspaces') {
        res.writeHead(503, { 'content-type': 'application/json' });
        return void res.end('{"error":"capacity"}');
      }
      good()(req, res);
    });
    const results = await runSmoke(url);
    expect(byName(results, 'hosted-create')).toMatchObject({ ok: false, detail: 'status 503' });
    expect(byName(results, 'hosted-call-denied')).toMatchObject({ ok: false });
    expect(results.filter((r) => !r.ok)).toHaveLength(7);
  });
});

describe('smoke CLI exit codes', () => {
  it('exits 0 and prints PASS lines when every check passes', async () => {
    const { code, stdout } = await runCli([await stub(good())]);
    expect(code).toBe(0);
    expect(stdout.trim().split('\n')).toEqual(['PASS healthz', 'PASS root', 'PASS watch', 'PASS scenarios', 'PASS run', 'PASS hosted-status']);
  });

  it('exits 1 and prints a FAIL line when a check fails', async () => {
    const { code, stdout } = await runCli([await stub(good({ healthzStatus: 500 }))]);
    expect(code).toBe(1);
    expect(stdout).toContain('FAIL healthz: status 500');
  });

  it('exits 2 when the URL is missing or not http(s)', async () => {
    expect((await runCli([])).code).toBe(2);
    expect((await runCli(['ftp://example.com'])).code).toBe(2);
    expect((await runCli(['not a url'])).code).toBe(2);
  });
});
