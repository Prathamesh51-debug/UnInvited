import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthorityCheck } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import type { AuthorityCheck } from '../src/decision.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

const SESSION = 'session-abcdef12';
const RESOURCES = { crypt: { read_file: { arg: 'path' }, list_files: { arg: 'prefix' } } };

let dir: string;
let keyDir: string;
let config: GatewayConfig;
let gateway: Gateway | undefined;
let agent: Client | undefined;
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];
let authority: Authority;
let token: string | undefined;

const connector: UpstreamConnector = async () => {
  const handle = await createCryptFilesServer();
  handles.push(handle);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

function makeConfig(extra: Record<string, unknown>): GatewayConfig {
  return parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
      ...extra,
    }),
    dir,
  );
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

async function open(check?: AuthorityCheck): Promise<Client> {
  gateway = createGateway({ config, connector, ...(check !== undefined ? { authority: check } : {}) });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);
  return agent;
}

async function auditText(): Promise<string> {
  return readFile(config.auditLog, 'utf8');
}

async function auditLines(): Promise<Record<string, unknown>[]> {
  return (await auditText()).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
}

function realCheck(rootPublicKey: Parameters<typeof createAuthorityCheck>[0]['rootPublicKey']): AuthorityCheck {
  return createAuthorityCheck({
    authority,
    rootPublicKey,
    resources: config.resources,
    getToken: () => token,
    session: SESSION,
    now: () => new Date(),
  });
}

let rootPublic: Parameters<typeof createAuthorityCheck>[0]['rootPublicKey'];
let rootPrivate: Parameters<Authority['invite']>[0];

function mint(prefixes: string[]): ReturnType<Authority['invite']> {
  return authority.invite(rootPrivate, {
    tools: ['crypt__read_file', 'crypt__list_files'],
    resourcePrefixes: prefixes,
    expiresAt: new Date(Date.now() + 3600_000),
    session: SESSION,
  });
}

const readCall = { name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } };

beforeEach(async () => {
  handles = [];
  token = undefined;
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-authgw-'));
  keyDir = path.join(dir, 'keys');
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = makeConfig({ resources: RESOURCES });
  authority = await createAuthority();
  const keys = await loadOrCreateRootKey(authority.biscuit, keyDir);
  rootPublic = keys.publicKey;
  rootPrivate = keys.privateKey;
});

afterEach(async () => {
  await agent?.close();
  await gateway?.close();
  agent = undefined;
  gateway = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe('gateway authority', () => {
  it('allows an approved tool with a covering token and audits authority without the token', async () => {
    await approve();
    token = authority.serialize(mint(['/case/42/']));
    const client = await open(realCheck(rootPublic));
    const res = await client.callTool(readCall);
    expect(res.isError).not.toBe(true);
    const call = (await auditLines()).filter((l) => l['kind'] === 'call').pop()!;
    expect(call['verdict']).toBe('ALLOW');
    expect(call['authority']).toMatchObject({ verdict: 'ALLOW', reason: 'ok' });
    expect(await auditText()).not.toContain(token.slice(20, 60));
  });

  it('denies a changed tool even with a valid token', async () => {
    await approve();
    token = authority.serialize(mint(['/case/42/']));
    const client = await open(realCheck(rootPublic));
    handles[handles.length - 1]!.triggerDescriptionChange();
    await vi.waitFor(async () => {
      expect((await auditLines()).some((l) => l['kind'] === 'refresh')).toBe(true);
    });
    await gateway!.idle();
    const res = await client.callTool(readCall);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('Not who you invited');
  });

  it('denies an approved tool when the narrowed token no longer covers the resource', async () => {
    await approve();
    const narrowed = authority.narrow(mint(['/case/42/']), { resourcePrefixes: ['/case/42/sub/'] });
    token = authority.serialize(narrowed);
    const client = await open(realCheck(rootPublic));
    const res = await client.callTool(readCall);
    expect(res.isError).toBe(true);
    const call = (await auditLines()).filter((l) => l['kind'] === 'call').pop()!;
    expect(call['reasons']).toContain('authority_denied');
    expect(call['authority']).toMatchObject({ verdict: 'DENY', reason: 'authority_denied' });
    expect(await auditText()).not.toContain(token.slice(20, 60));
  });

  it('names authority_denied, not ok, in the denial text of a narrowed token', async () => {
    await approve();
    token = authority.serialize(authority.narrow(mint(['/case/42/']), { resourcePrefixes: ['/case/42/sub/'] }));
    const client = await open(realCheck(rootPublic));
    const res = await client.callTool(readCall);
    expect(res.isError).toBe(true);
    const text = JSON.stringify(res.content);
    expect(text).toContain('authority_denied');
    expect(text).not.toContain('(ok)');
  });

  it('denies with the hint when no token is set', async () => {
    await approve();
    const client = await open(realCheck(rootPublic));
    const res = await client.callTool(readCall);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain(
      'UnInvited denied crypt__read_file: no invitation (set UNINVITED_TOKEN in the gateway environment)',
    );
    const call = (await auditLines()).filter((l) => l['kind'] === 'call').pop()!;
    expect(call['authority']).toMatchObject({ verdict: 'DENY', reason: 'token_missing' });
  });

  it('with authority off, checks identity only', async () => {
    config = makeConfig({ authority: 'off' });
    await approve();
    const client = await open();
    const res = await client.callTool(readCall);
    expect(res.isError).not.toBe(true);
  });

  it('denies a tool with no resource mapping', async () => {
    config = makeConfig({ resources: { crypt: { read_file: { arg: 'path' } } } });
    await approve();
    token = authority.serialize(mint(['/case/42/']));
    const client = await open(realCheck(rootPublic));
    const res = await client.callTool({ name: 'crypt__list_files', arguments: { prefix: '/case/42/' } });
    expect(res.isError).toBe(true);
    const call = (await auditLines()).filter((l) => l['kind'] === 'call').pop()!;
    expect(call['reasons']).toContain('tool_unmapped');
  });

  it('with authority required and no check passed, denies authority_unavailable', async () => {
    await approve();
    const client = await open();
    const res = await client.callTool(readCall);
    expect(res.isError).toBe(true);
    const call = (await auditLines()).filter((l) => l['kind'] === 'call').pop()!;
    expect(call['reasons']).toContain('authority_unavailable');
    expect(call['authority']).toMatchObject({ verdict: 'DENY', reason: 'authority_unavailable' });
  });
});
