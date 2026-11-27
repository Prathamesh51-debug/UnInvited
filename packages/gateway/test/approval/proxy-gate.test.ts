import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalGate, GateResult } from '../../src/approval/types.js';
import { parseConfig } from '../../src/config.js';
import type { GatewayConfig } from '../../src/config.js';
import type { AuthorityCheck, CallContext } from '../../src/decision.js';
import { writeLockAtomic } from '../../src/lockfile.js';
import { approveServer } from '../../src/pins.js';
import { createGateway } from '../../src/proxy.js';
import type { Gateway } from '../../src/proxy.js';
import { listAllTools, resolveIdentity } from '../../src/upstream.js';
import type { UpstreamConnector } from '../../src/upstream.js';

let dir: string;
let config: GatewayConfig;
let gateway: Gateway | undefined;
let agent: Client | undefined;
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];

const connector: UpstreamConnector = async () => {
  const handle = await createCryptFilesServer();
  handles.push(handle);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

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

async function open(gate?: ApprovalGate, authority?: AuthorityCheck): Promise<Client> {
  gateway = createGateway({
    config,
    connector,
    ...(gate !== undefined ? { approvalGate: gate } : {}),
    ...(authority !== undefined ? { authority } : {}),
  });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);
  return agent;
}

async function auditLines(): Promise<Record<string, unknown>[]> {
  const text = await readFile(config.auditLog, 'utf8');
  return text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
}

function stub(result: GateResult | (() => Promise<GateResult>), seen: CallContext[] = []): ApprovalGate & { closed: number } {
  const g = {
    closed: 0,
    async check(ctx: CallContext): Promise<GateResult> {
      seen.push(ctx);
      return typeof result === 'function' ? result() : result;
    },
    async close(): Promise<void> {
      g.closed += 1;
    },
  };
  return g;
}

const CALL = { name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } };
const text = (r: unknown): string => ((r as { content: { text: string }[] }).content[0]?.text) ?? '';

beforeEach(async () => {
  handles = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-gate-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      authority: 'off',
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  await approve();
});

afterEach(async () => {
  await agent?.close();
  await gateway?.close();
  agent = undefined;
  gateway = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe('approval gate stage in handleCall', () => {
  it('with no gate configured, a call is forwarded as before', async () => {
    const client = await open();
    const res = await client.callTool(CALL);
    expect(res.isError).toBeFalsy();
  });

  it('a none result forwards after one pass', async () => {
    const seen: CallContext[] = [];
    const client = await open(stub({ kind: 'none' }, seen));
    const res = await client.callTool(CALL);
    expect(res.isError).toBeFalsy();
    expect(seen).toHaveLength(1);
  });

  it.each([
    ['approval_denied', 'denied'],
    ['approval_timeout', 'Allow the request'],
    ['approval_queue_full', 'too many'],
    ['approval_unavailable', 'unavailable'],
    ['approval_aborted', 'cancelled'],
    ['approval_stale', 'changed'],
  ] as const)('a %s deny returns an error with its own text and the id on the audit line', async (reason, fragment) => {
    const client = await open(stub({ kind: 'deny', reason, id: 'abc123' }));
    const res = await client.callTool(CALL);
    expect(res.isError).toBe(true);
    expect(text(res)).toContain(fragment);
    expect(text(res)).not.toContain('notes.md');
    const last = (await auditLines()).at(-1)!;
    expect(last['verdict']).toBe('DENY');
    expect(last['reasons']).toEqual([reason]);
    expect(last['approvalId']).toBe('abc123');
  });

  it('a gate that throws denies with approval_unavailable', async () => {
    const client = await open(
      stub(async () => {
        throw new Error('boom');
      }),
    );
    const res = await client.callTool(CALL);
    expect(res.isError).toBe(true);
    expect((await auditLines()).at(-1)!['reasons']).toEqual(['approval_unavailable']);
  });

  it('a release runs a second pass without the gate, forwards, and records the id', async () => {
    const seen: CallContext[] = [];
    let fp = '';
    const gate = stub(async () => ({ kind: 'release', id: 'rid', fingerprint: fp }), seen);
    const client = await open({
      ...gate,
      async check(ctx, s) {
        fp = ctx.fingerprint ?? '';
        return gate.check(ctx, s);
      },
      close: () => gate.close(),
    });
    const res = await client.callTool(CALL);
    expect(res.isError).toBeFalsy();
    expect(seen).toHaveLength(1);
    const last = (await auditLines()).at(-1)!;
    expect(last['verdict']).toBe('ALLOW');
    expect(last['approvalId']).toBe('rid');
  });

  it('a release with a different fingerprint denies with approval_stale and forwards nothing', async () => {
    const client = await open(stub({ kind: 'release', id: 'rid', fingerprint: 'sha256:other' }));
    const res = await client.callTool(CALL);
    expect(res.isError).toBe(true);
    const last = (await auditLines()).at(-1)!;
    expect(last['reasons']).toEqual(['approval_stale']);
    expect(last['approvalId']).toBe('rid');
  });

  it('spends no budget while held or denied, and spends once on release', async () => {
    let commits = 0;
    const authority: AuthorityCheck = () => ({
      verdict: 'ALLOW',
      reasons: ['ok'],
      commit: async () => {
        commits += 1;
        return undefined;
      },
    });
    let mode: GateResult = { kind: 'deny', reason: 'approval_timeout', id: 'x' };
    let fp = '';
    const gate: ApprovalGate = {
      async check(ctx) {
        fp = ctx.fingerprint ?? '';
        return mode.kind === 'release' ? { ...mode, fingerprint: fp } : mode;
      },
      async close() {},
    };
    const client = await open(gate, authority);
    await client.callTool(CALL);
    expect(commits).toBe(0);
    mode = { kind: 'release', id: 'x', fingerprint: '' };
    const res = await client.callTool(CALL);
    expect(res.isError).toBeFalsy();
    expect(commits).toBe(1);
  });

  it('never runs the gate when authority denies', async () => {
    const seen: CallContext[] = [];
    const client = await open(stub({ kind: 'none' }, seen), () => ({ verdict: 'DENY', reasons: ['authority_denied'] }));
    const res = await client.callTool(CALL);
    expect(res.isError).toBe(true);
    expect(seen).toHaveLength(0);
  });

  it('close() closes the gate', async () => {
    const gate = stub({ kind: 'none' });
    await open(gate);
    await gateway!.close();
    expect(gate.closed).toBe(1);
  });

  it('passes an abort signal that fires when the agent connection closes', async () => {
    let aborted: Promise<void> | undefined;
    let started!: () => void;
    const hasStarted = new Promise<void>((r) => (started = r));
    const gate: ApprovalGate = {
      async check(_ctx, signal) {
        aborted = new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          signal?.addEventListener('abort', () => resolve());
        });
        started();
        expect(signal).toBeDefined();
        await aborted;
        return { kind: 'deny', reason: 'approval_aborted' };
      },
      async close() {},
    };
    const client = await open(gate);
    void client.callTool(CALL).catch(() => {});
    await hasStarted;
    await agent!.close();
    await expect(aborted).resolves.toBeUndefined();
  });
});
