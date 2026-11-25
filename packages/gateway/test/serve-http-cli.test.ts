// Spawns the real bin (bin/uninvited.mjs -> dist) with `serve --http` on an ephemeral loopback port.
import { execSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';

const pkgDir = fileURLToPath(new URL('../', import.meta.url));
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
  const authorityDist = path.join(pkgDir, '..', 'authority', 'dist', 'index.js');
  if (existsSync(served) && existsSync(authorityDist) && statSync(served).mtimeMs >= newestMtime(path.join(pkgDir, 'src'))) return;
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

function run(args: string[], env: Record<string, string> = {}): Running {
  const base: NodeJS.ProcessEnv = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' };
  delete base['NODE_ENV'];
  delete base['ALLOWED_HOSTS'];
  delete base['HOST'];
  delete base['PORT'];
  const child = spawn(process.execPath, [bin, ...args], { env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')));
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')));
  const exited = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
  return { child, stdout: () => out, stderr: () => err, exited };
}

async function listeningPort(r: Running): Promise<number> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const line = r.stdout().split('\n')[0] ?? '';
    if (r.stdout().includes('\n') && line !== '') return (JSON.parse(line) as { port: number }).port;
    if (r.child.exitCode !== null) throw new Error(`exited early: ${r.stderr()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('no listening line');
}

/** Stateless upstream: a fresh server and transport per request, so it can be initialized any number of times. */
async function startEcho(): Promise<string> {
  echo = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const server = new McpServer({ name: 'echo', version: '1.0.0' });
        server.registerTool(
          'echo',
          { description: 'Return the text.', inputSchema: z.object({ text: z.string() }) },
          async ({ text }) => ({ content: [{ type: 'text' as const, text }] }),
        );
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await server.connect(transport);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
        const method = req.method ?? 'GET';
        const body = method === 'POST' ? Buffer.concat(chunks) : undefined;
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
let echo: HttpServer;
let running: Running[];
let client: Client | undefined;

beforeAll(() => {
  ensureBuilt();
}, 180_000);

beforeEach(async () => {
  running = [];
  client = undefined;
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-serve-http-'));
  const url = await startEcho();
  const text = JSON.stringify({
    version: 1,
    lockfile: 'uninvited.lock',
    auditLog: 'audit.jsonl',
    authority: 'off',
    servers: [{ alias: 'echo', transport: 'http', url }],
  });
  await writeFile(path.join(dir, 'uninvited.config.json'), text);
  const config = parseConfig(text, dir);
  const id = await resolveIdentity(config.servers[0]!, dir);
  if (!id.ok) throw new Error('identity');
  const c = new Client({ name: 'approver', version: '0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  const tools = await listAllTools(c);
  await c.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'echo', id.id, tools, undefined, new Date()));
});

afterEach(async () => {
  await client?.close().catch(() => {});
  for (const r of running) {
    if (r.child.exitCode === null) r.child.kill('SIGKILL');
    await r.exited;
  }
  echo.closeAllConnections();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

const cfgArgs = (): string[] => ['serve', '--config', path.join(dir, 'uninvited.config.json')];

describe('uninvited serve --http (real bin)', () => {
  it('serves tools/list over HTTP, prints one JSON line on stdout, and shuts down', async () => {
    const r = run([...cfgArgs(), '--http', '--port', '0']);
    running.push(r);
    const port = await listeningPort(r);

    client = new Client({ name: 'agent', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual(['echo__echo']);
    await client.close();
    client = undefined;

    r.child.kill('SIGTERM');
    const code = await r.exited;
    // Windows terminates the process without running signal handlers, so the exit code is only checked on POSIX.
    if (process.platform !== 'win32') expect(code).toBe(0);
    const lines = r.stdout().split('\n').filter((l) => l !== '');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({ event: 'listening', host: '127.0.0.1', port });
    expect(r.child.exitCode !== null || r.child.signalCode !== null).toBe(true);
  }, 60_000);

  it('refuses a non-loopback host without ALLOWED_HOSTS (exit 2, clear message, empty stdout)', async () => {
    const r = run([...cfgArgs(), '--http', '--port', '0', '--host', '0.0.0.0']);
    running.push(r);
    expect(await r.exited).toBe(2);
    expect(r.stderr()).toContain('ALLOWED_HOSTS is required');
    expect(r.stdout()).toBe('');
  }, 30_000);

  it('honors HOST and PORT from the environment, with flags taking priority', async () => {
    const r = run([...cfgArgs(), '--http'], { HOST: '0.0.0.0', PORT: '0' });
    running.push(r);
    expect(await r.exited).toBe(2);
    expect(r.stderr()).toContain('ALLOWED_HOSTS is required');

    const ok = run([...cfgArgs(), '--http', '--host', '127.0.0.1'], { HOST: '0.0.0.0', PORT: '0' });
    running.push(ok);
    expect(await listeningPort(ok)).toBeGreaterThan(0);
  }, 60_000);

  it('exits 2 on an unknown flag, a repeated flag, and a bad port', async () => {
    for (const extra of [['--nope'], ['--http', '--http'], ['--http', '--port', '70000'], ['--port', '1']]) {
      const r = run([...cfgArgs(), ...extra]);
      running.push(r);
      expect(await r.exited).toBe(2);
      expect(r.stdout()).toBe('');
    }
  }, 60_000);
});
