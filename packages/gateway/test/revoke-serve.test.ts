// A running `serve --http` gateway (real bin) must deny a token as soon as `uninvited revoke` writes
// the revocation file, with no restart.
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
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
let keyDir: string;
let echo: HttpServer;
let child: ChildProcess | undefined;
let exited: Promise<unknown> | undefined;
let configPath: string;

beforeEach(async () => {
  ensureBuilt();
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-revoke-serve-'));
  keyDir = path.join(dir, 'keys');
  const url = await startEcho();
  const text = JSON.stringify({
    version: 1,
    lockfile: 'uninvited.lock',
    auditLog: 'audit.jsonl',
    servers: [{ alias: 'echo', transport: 'http', url }],
    resources: { echo: { echo: { arg: 'text' } } },
  });
  configPath = path.join(dir, 'uninvited.config.json');
  await writeFile(configPath, text);
  const config = parseConfig(text, dir);
  const id = await resolveIdentity(config.servers[0]!, dir);
  if (!id.ok) throw new Error('identity');
  const c = new Client({ name: 'approver', version: '0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  const tools = await listAllTools(c);
  await c.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'echo', id.id, tools, undefined, new Date()));
}, 180_000);

afterEach(async () => {
  if (child !== undefined && child.exitCode === null) child.kill('SIGKILL');
  await exited;
  child = undefined;
  echo.closeAllConnections();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runCli(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) }, { keyDir, cwd: dir });
  return { code, out, err };
}

async function startServe(): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' };
  for (const k of ['NODE_ENV', 'ALLOWED_HOSTS', 'HOST', 'PORT', 'UNINVITED_TOKEN']) delete env[k];
  const c = spawn(process.execPath, [bin, 'serve', '--config', configPath, '--key-dir', keyDir, '--http', '--port', '0'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = c;
  let out = '';
  let err = '';
  c.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')));
  c.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')));
  exited = new Promise((resolve) => c.once('close', resolve));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const line = out.split('\n')[0] ?? '';
    if (out.includes('\n') && line !== '') return (JSON.parse(line) as { port: number }).port;
    if (c.exitCode !== null) throw new Error(`gateway exited early: ${err}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('gateway did not start');
}

/** True when the call returned the echoed text; false when the gateway denied it. */
async function callAllowed(port: number, token: string): Promise<boolean> {
  const client = new Client({ name: 'agent', version: '0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  try {
    const r = await client.callTool({ name: 'echo__echo', arguments: { text: '/case/42/notes.md' } });
    return r.isError !== true;
  } catch {
    return false;
  } finally {
    await client.close().catch(() => {});
  }
}

describe('revoke against a running serve --http gateway', () => {
  it('denies the revoked token on the next call without a restart, and leaves its parent usable', async () => {
    const parent = (await cli(['invite', '--tools', 'echo__echo', '--prefix', '/case/42/', '--expires', '1h'])).out.trim();
    const narrowed = (await cli(['narrow', parent, '--expires', '30m'])).out.trim();
    expect(parent).not.toBe('');
    expect(narrowed).not.toBe('');

    const port = await startServe();
    expect(await callAllowed(port, narrowed)).toBe(true);
    expect(await callAllowed(port, parent)).toBe(true);

    const r = await cli(['revoke', narrowed, '--config', configPath]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^revoked [0-9a-f]{128}\n$/);
    expect(r.out + r.err).not.toContain(narrowed);

    expect(child!.exitCode).toBeNull();
    expect(await callAllowed(port, narrowed)).toBe(false);
    expect(await callAllowed(port, parent)).toBe(true);
  }, 120_000);
});
