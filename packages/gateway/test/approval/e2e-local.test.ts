// Feature: human-approval, task 7.1. Real bins (`serve --http` and `ui`) on 127.0.0.1, one temp config
// with an `approvals` section, sharing one approvalDir. No mocks.
import { execSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config.js';
import { writeLockAtomic } from '../../src/lockfile.js';
import { approveServer } from '../../src/pins.js';
import { listAllTools, resolveIdentity } from '../../src/upstream.js';

const pkgDir = fileURLToPath(new URL('../../', import.meta.url));
const bin = path.join(pkgDir, 'bin', 'uninvited.mjs');

function newestMtime(dir: string): number {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    newest = Math.max(newest, e.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

/** The bin runs the compiled output, so rebuild when dist is missing or older than src. */
function ensureBuilt(): void {
  const served = path.join(pkgDir, 'dist', 'serve.js');
  const ui = path.join(pkgDir, 'dist', 'console', 'cli-ui.js');
  const authorityDist = path.join(pkgDir, '..', 'authority', 'dist', 'index.js');
  const srcNewest = newestMtime(path.join(pkgDir, 'src'));
  if (existsSync(served) && existsSync(ui) && existsSync(authorityDist) && statSync(served).mtimeMs >= srcNewest && statSync(ui).mtimeMs >= srcNewest) return;
  execSync('pnpm --filter @uninvited/gateway build', {
    cwd: path.join(pkgDir, '..', '..'),
    stdio: 'ignore',
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  });
}

interface Running {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
}

function run(args: string[]): Running {
  const env: NodeJS.ProcessEnv = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' };
  for (const k of ['NODE_ENV', 'HOST', 'ALLOWED_HOSTS', 'PORT']) delete env[k];
  const child = spawn(process.execPath, [bin, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')));
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')));
  const exited = new Promise<number | null>((resolve) => child.once('close', () => resolve(child.exitCode)));
  return { child, stdout: () => out, stderr: () => err, exited };
}

/** Kills the process and its children; on Windows `taskkill /T` reaches the whole tree. */
async function killTree(r: Running): Promise<void> {
  if (r.child.exitCode === null && r.child.signalCode === null && r.child.pid !== undefined) {
    if (process.platform === 'win32') {
      try {
        execSync(`taskkill /pid ${String(r.child.pid)} /T /F`, { stdio: 'ignore' });
      } catch {
        r.child.kill('SIGKILL');
      }
    } else r.child.kill('SIGKILL');
  }
  await r.exited;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(what: string, fn: () => T | undefined | Promise<T | undefined>, r?: Running): Promise<T> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v !== undefined) return v;
    if (r !== undefined && r.child.exitCode !== null) throw new Error(`${what}: exited early: ${r.stderr()}`);
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let echo: HttpServer;
let forwarded: number;
/** Stateless upstream that counts `tools/call` requests. */
async function startEcho(): Promise<string> {
  echo = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const body = req.method === 'POST' ? Buffer.concat(chunks) : undefined;
        if (body !== undefined && body.toString('utf8').includes('"tools/call"')) forwarded++;
        const server = new McpServer({ name: 'echo', version: '1.0.0' });
        server.registerTool(
          'echo',
          { description: 'Return the text.', inputSchema: z.object({ text: z.string() }) },
          async ({ text }) => ({ content: [{ type: 'text' as const, text: `ECHOED:${text.length}` }] }),
        );
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await server.connect(transport);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
        const method = req.method ?? 'GET';
        const r = await transport.handleRequest(new Request(`http://127.0.0.1${req.url ?? '/'}`, { method, headers, ...(body === undefined ? {} : { body }) }));
        const out: Record<string, string> = {};
        r.headers.forEach((v, k) => (out[k] = v));
        res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
        await server.close();
      })().catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(echo.address() as AddressInfo).port}/mcp`;
}

let dir: string;
let configPath: string;
let running: Running[];
let client: Client | undefined;

beforeAll(() => {
  ensureBuilt();
}, 180_000);

beforeEach(async () => {
  running = [];
  client = undefined;
  forwarded = 0;
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-approval-e2e-'));
  configPath = path.join(dir, 'uninvited.config.json');
  const url = await startEcho();
  const text = JSON.stringify({
    version: 1,
    lockfile: 'uninvited.lock',
    auditLog: 'audit.jsonl',
    approvalDir: 'approvals',
    authority: 'off',
    approvals: { rules: [{ tool: 'echo/echo' }], holdMs: 1000, graceMs: 30000, maxPending: 5 },
    servers: [{ alias: 'echo', transport: 'http', url }],
  });
  await writeFile(configPath, text);
  const config = parseConfig(text, dir);
  const id = await resolveIdentity(config.servers[0]!, dir);
  if (!id.ok) throw new Error('identity');
  const c = new Client({ name: 'approver', version: '0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  const tools = await listAllTools(c);
  await c.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'echo', id.id, tools, undefined, new Date()));
  forwarded = 0;
});

afterEach(async () => {
  await client?.close().catch(() => {});
  for (const r of running) await killTree(r);
  echo.closeAllConnections();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

interface Pending {
  id: string;
  alias: string;
  tool: string;
  argNames: string[];
  state: string;
}

describe('human approval, local end to end (real serve --http and ui)', () => {
  it('holds, lapses, allows once, denies, and leaks no argument value', async () => {
    const SECRET = 'argvalue-9f3c1d7e2b';
    const SECRET2 = 'otherval-5a8e4c0b77';

    const serve = run(['serve', '--config', configPath, '--http', '--port', '0']);
    running.push(serve);
    const port = await waitFor('serve listening', () => {
      const line = serve.stdout().split('\n')[0] ?? '';
      return serve.stdout().includes('\n') && line !== '' ? (JSON.parse(line) as { port: number }).port : undefined;
    }, serve);

    const ui = run(['ui', '--config', configPath, '--port', '0']);
    running.push(ui);
    const uiUrl = new URL(
      await waitFor('ui url', () => /open (http:\/\/127\.0\.0\.1:\d+\/#secret=\S+)/.exec(ui.stdout())?.[1], ui),
    );
    const consoleSecret = uiUrl.hash.slice('#secret='.length);
    const base = `http://127.0.0.1:${uiUrl.port}`;
    const ex = await fetch(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: consoleSecret }),
    });
    expect(ex.status).toBe(200);
    const { session } = (await ex.json()) as { session: string };
    const auth = { Authorization: `Bearer ${session}` };
    const listPending = async (): Promise<Pending[]> =>
      ((await (await fetch(`${base}/api/approvals`, { headers: auth })).json()) as { pending: Pending[] }).pending;
    const decide = (id: string, decision: 'allow' | 'deny'): Promise<Response> =>
      fetch(`${base}/api/approvals/${id}/decision`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
    expect((await fetch(`${base}/api/approvals`)).status).toBe(401);

    client = new Client({ name: 'agent', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const call = async (text: string): Promise<{ isError: boolean; text: string }> => {
      const r = (await client!.callTool({ name: 'echo__echo', arguments: { text } })) as {
        isError?: boolean;
        content: { type: string; text?: string }[];
      };
      return { isError: r.isError === true, text: r.content.map((c) => c.text ?? '').join('\n') };
    };

    // 1. Matching call is held, hits the hold limit, and is denied with the request id; nothing forwarded.
    const first = await call(SECRET);
    expect(first.isError).toBe(true);
    expect(first.text).toContain('retry');
    expect(forwarded).toBe(0);
    const pending = await waitFor('lapsed request', async () => {
      const p = await listPending();
      return p.length === 1 ? p : undefined;
    });
    const req = pending[0]!;
    expect(req).toMatchObject({ alias: 'echo', tool: 'echo', argNames: ['text'], state: 'lapsed' });
    expect(first.text).toContain(req.id);

    // 2. Allow once; the retry is forwarded once.
    expect((await decide(req.id, 'allow')).status).toBe(200);
    expect((await decide(req.id, 'deny')).status).toBe(409);
    const released = await call(SECRET);
    expect(released.isError).toBe(false);
    expect(released.text).toBe(`ECHOED:${SECRET.length}`);
    expect(forwarded).toBe(1);

    // 3. The grant is spent: the next identical call is held again and not forwarded.
    const again = await call(SECRET);
    expect(again.isError).toBe(true);
    expect(forwarded).toBe(1);
    const second = await waitFor('new request', async () => {
      const p = await listPending();
      return p.length === 1 && p[0]!.id !== req.id ? p[0] : undefined;
    });

    // 4. Deny while the call is still held (a different argument, so a different request).
    const denied = call(SECRET2);
    const held = await waitFor('second held request', async () => {
      const p = await listPending();
      return p.find((x) => x.id !== req.id && x.id !== second.id);
    });
    expect((await decide(held.id, 'deny')).status).toBe(200);
    const d = await denied;
    expect(d.isError).toBe(true);
    expect(d.text).toContain('the approver said no');
    expect(d.text).toContain(held.id);
    expect(forwarded).toBe(1);

    await client.close();
    client = undefined;

    // 5. Audit has approval lines; no output carries an argument value or a token.
    const auditText = await readFile(path.join(dir, 'audit.jsonl'), 'utf8');
    const lines = auditText.split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
    const approvals = lines.filter((l) => l['kind'] === 'approval');
    expect(approvals.length).toBeGreaterThanOrEqual(4);
    const states = approvals.map((l) => l['approvalState']);
    expect(states).toContain('allowed');
    expect(states).toContain('denied');
    expect(lines.some((l) => l['kind'] === 'call' && l['approvalId'] === req.id)).toBe(true);

    for (const r of [serve, ui]) await killTree(r);
    const everything = [auditText, serve.stdout(), serve.stderr(), ui.stdout().replace(consoleSecret, ''), ui.stderr()].join('\n');
    for (const v of [SECRET, SECRET2]) expect(everything).not.toContain(v);
    expect(serve.stderr()).not.toContain(session);
    expect(ui.stderr()).not.toContain(consoleSecret);
    expect(ui.stderr()).not.toContain(session);
    expect(serve.child.exitCode !== null || serve.child.signalCode !== null).toBe(true);
    expect(ui.child.exitCode !== null || ui.child.signalCode !== null).toBe(true);
  }, 120_000);
});
