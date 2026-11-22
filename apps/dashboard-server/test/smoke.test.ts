import { spawn } from 'node:child_process';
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
  it('passes all four checks, so the harness accepts the Origin the script sends', async () => {
    const h = await harness();
    const results = await runSmoke(`http://127.0.0.1:${h.port}`);
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ['healthz', true],
      ['root', true],
      ['scenarios', true],
      ['run', true],
    ]);
  });
});

describe('runSmoke against stub servers', () => {
  it('fails healthz on 500 and still runs the other checks', async () => {
    const url = await stub(good({ healthzStatus: 500 }));
    const results = await runSmoke(url);
    expect(byName(results, 'healthz')).toMatchObject({ ok: false, detail: 'status 500' });
    expect(results).toHaveLength(4);
    expect(results.filter((r) => r.ok).map((r) => r.name)).toEqual(['root', 'scenarios', 'run']);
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
    expect(results).toHaveLength(4);
    expect(results.every((r) => !r.ok && r.detail === 'timeout')).toBe(true);
  });
});

describe('smoke CLI exit codes', () => {
  it('exits 0 and prints PASS lines when every check passes', async () => {
    const { code, stdout } = await runCli([await stub(good())]);
    expect(code).toBe(0);
    expect(stdout.trim().split('\n')).toEqual(['PASS healthz', 'PASS root', 'PASS scenarios', 'PASS run']);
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
