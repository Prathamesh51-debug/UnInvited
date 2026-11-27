import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileAuditSink } from '../src/audit.js';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { createLocalApprovalsPort } from '../src/console/local/approvals.js';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvent } from '../src/events.js';
import { startHttpServe } from '../src/http-serve.js';
import type { HttpServeHandle } from '../src/http-serve.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { createLocalApprovalGate } from '../src/serve.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

let dir: string;
let configPath: string;
let config: GatewayConfig;
let gateway: Gateway | undefined;
let http: HttpServeHandle | undefined;
let clients: Client[];
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];

const CALL = { name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } };
const text = (r: unknown): string => ((r as { content: { text: string }[] }).content[0]?.text) ?? '';

const connector: UpstreamConnector = async () => {
  const handle = await createCryptFilesServer();
  handles.push(handle);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function writeConfig(extra: Record<string, unknown>): Promise<void> {
  const body = {
    version: 1,
    authority: 'off',
    lockfile: 'uninvited.lock',
    auditLog: 'audit.jsonl',
    servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    resources: { crypt: { read_file: { arg: 'path' } } },
    ...extra,
  };
  await writeFile(configPath, JSON.stringify(body));
  config = parseConfig(JSON.stringify(body), dir);
}

async function approve(): Promise<void> {
  const server = config.servers[0]!;
  const id = await resolveIdentity(server, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const client = new Client({ name: 't', version: '0' });
  await client.connect(await connector(server, config.baseDir));
  const tools = await listAllTools(client);
  await client.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, undefined, new Date()));
}

async function build(): Promise<boolean> {
  const events = createGatewayEvents();
  const seen: GatewayEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const audit = createFileAuditSink(config.auditLog);
  const approvalGate = await createLocalApprovalGate(config, configPath, { events, audit, gate: { pollMs: 20 } });
  gateway = createGateway({ config, connector, events, audit, ...(approvalGate === undefined ? {} : { approvalGate }) });
  await gateway.start();
  return approvalGate !== undefined;
}

async function viaMemory(): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway!.connect(b);
  const c = new Client({ name: 'agent', version: '0' });
  await c.connect(a);
  clients.push(c);
  return c;
}

async function viaHttp(): Promise<Client> {
  http = await startHttpServe({ gateway: gateway!, port: 0 });
  const c = new Client({ name: 'agent', version: '0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${http.port}/mcp`)));
  clients.push(c);
  return c;
}

/** A separate store instance on the same directory, as the console process would have. */
function consolePort() {
  return createLocalApprovalsPort({ configPath, approvalDir: config.approvalDir!, auditLog: config.auditLog });
}

async function waitForPending(): Promise<string> {
  const port = consolePort();
  for (let i = 0; i < 200; i++) {
    const { pending } = await port.list();
    if (pending[0] !== undefined) return pending[0].id;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('no pending request');
}

beforeEach(async () => {
  handles = [];
  clients = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-serve-'));
  configPath = path.join(dir, 'uninvited.config.json');
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
});

afterEach(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await http?.close();
  http = undefined;
  await gateway?.close();
  gateway = undefined;
  await rm(dir, { recursive: true, force: true });
});

const withRules = { approvals: { rules: [{ tool: 'crypt/read_file' }], holdMs: 1000 } };

describe('serve approval wiring', () => {
  it('builds no gate without an approvals section, and the call is forwarded', async () => {
    await writeConfig({});
    await approve();
    expect(await build()).toBe(false);
    const res = await (await viaMemory()).callTool(CALL);
    expect(res.isError).not.toBe(true);
  });

  for (const [name, open] of [
    ['stdio (in memory)', viaMemory],
    ['HTTP', viaHttp],
  ] as const) {
    describe(name, () => {
      it('releases a held call after an Allow written through the local approvals port', async () => {
        await writeConfig(withRules);
        await approve();
        expect(await build()).toBe(true);
        const client = await open();
        const call = client.callTool(CALL);
        const id = await waitForPending();
        await consolePort().decide(id, 'allow');
        const res = await call;
        expect(res.isError).not.toBe(true);
        const audit = await readFile(config.auditLog, 'utf8');
        expect(audit).toContain('"kind":"approval"');
        expect(audit).toContain(id);
      });

      it('denies a held call after a Deny', async () => {
        await writeConfig(withRules);
        await approve();
        await build();
        const client = await open();
        const call = client.callTool(CALL);
        await consolePort().decide(await waitForPending(), 'deny');
        const res = await call;
        expect(res.isError).toBe(true);
        expect(text(res)).toContain('approver said no');
      });

      it('denies on timeout when nobody decides', async () => {
        await writeConfig(withRules);
        await approve();
        await build();
        const res = await (await open()).callTool(CALL);
        expect(res.isError).toBe(true);
        expect(text(res)).toContain('no decision yet');
      });
    });
  }
});
