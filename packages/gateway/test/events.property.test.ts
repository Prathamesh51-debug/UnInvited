import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAuthorityCheck } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvent } from '../src/events.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

const SESSION = 'session-abcdef12';
const ALLOWED_KEYS = new Set(['kind', 'ts', 'alias', 'tool', 'reason']);

let dir: string;
let config: GatewayConfig;
let gateway: Gateway | undefined;
let agent: Client | undefined;

const connector: UpstreamConnector = async () => {
  const handle = await createCryptFilesServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-evsec-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
      resources: { crypt: { read_file: { arg: 'path' }, list_files: { arg: 'prefix' } } },
    }),
    dir,
  );
});

afterEach(async () => {
  await agent?.close();
  await gateway?.close();
  agent = undefined;
  gateway = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe('gateway events', () => {
  // Feature: engine-remote-rules, Property 6: Events never carry secrets
  it('Property 6: events never carry the token text or argument values', async () => {
    const authority = await createAuthority();
    const keys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys'));
    const token = authority.serialize(
      authority.invite(keys.privateKey, {
        tools: ['crypt__read_file', 'crypt__list_files'],
        resourcePrefixes: ['/case/42/'],
        expiresAt: new Date(Date.now() + 3600_000),
        session: SESSION,
      }),
    );

    const server = config.servers[0]!;
    const id = await resolveIdentity(server, config.baseDir);
    if (!id.ok) throw new Error('identity');
    const probe = new Client({ name: 't', version: '0' });
    await probe.connect(await connector(server, config.baseDir));
    const tools = await listAllTools(probe);
    await probe.close();
    await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, undefined, new Date()));

    const events = createGatewayEvents();
    const seen: GatewayEvent[] = [];
    events.subscribe((e) => seen.push(e));
    gateway = createGateway({
      config,
      connector,
      events,
      authority: createAuthorityCheck({
        authority,
        rootPublicKey: keys.publicKey,
        resources: config.resources,
        getToken: () => token,
        session: SESSION,
        now: () => new Date(),
      }),
    });
    await gateway.start();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await gateway.connect(b);
    agent = new Client({ name: 'agent', version: '0' });
    await agent.connect(a);
    const client = agent;

    const secretArb = fc.string({ minLength: 4, maxLength: 24 }).map((s) => `SECRET~${s}`);
    const callArb = fc.record({
      inside: fc.boolean(),
      secret: secretArb,
      note: secretArb,
      tool: fc.constantFrom('crypt__read_file', 'crypt__list_files'),
    });

    await fc.assert(
      fc.asyncProperty(fc.array(callArb, { minLength: 1, maxLength: 5 }), async (calls) => {
        seen.length = 0;
        const secrets: string[] = [];
        for (const c of calls) {
          secrets.push(c.secret, c.note);
          const base = c.inside ? '/case/42/' : '/hr/';
          const arg = c.tool === 'crypt__read_file' ? 'path' : 'prefix';
          await client.callTool({ name: c.tool, arguments: { [arg]: base + c.secret, note: c.note } });
        }
        await gateway!.idle();
        expect(seen.length).toBeGreaterThan(0);
        const tokenChunks = [token, token.slice(0, 40), token.slice(20, 60), token.slice(-40)];
        for (const e of seen) {
          expect(Object.keys(e).every((k) => ALLOWED_KEYS.has(k))).toBe(true);
          const text = JSON.stringify(e);
          for (const t of tokenChunks) expect(text.includes(t)).toBe(false);
          for (const s of secrets) {
            expect(text.includes(s)).toBe(false);
            expect(text.includes(JSON.stringify(s).slice(1, -1))).toBe(false);
          }
        }
      }),
    );
  }, 120_000); // each run drives up to 5 gateway calls; 200 runs (CI) pass the 5 s default
});
