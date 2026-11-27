import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import * as z from 'zod/v4';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApprovalGate } from '../../src/approval/gate.js';
import { createMemoryApprovalStore } from '../../src/approval/memory-store.js';
import type { ApprovalSettings, ApprovalStore } from '../../src/approval/types.js';
import { parseConfig } from '../../src/config.js';
import type { GatewayConfig } from '../../src/config.js';
import { writeLockAtomic } from '../../src/lockfile.js';
import { approveServer } from '../../src/pins.js';
import { createGateway } from '../../src/proxy.js';
import { listAllTools, resolveIdentity } from '../../src/upstream.js';
import type { UpstreamConnector } from '../../src/upstream.js';

const START = 1_000_000;
const settings: ApprovalSettings = {
  rules: [{ tool: 'spy/read_file', resourcePrefix: '/case/' }],
  holdMs: 1000,
  graceMs: 5000,
  maxPending: 2,
};
const FRAGMENT: Record<string, string> = {
  approval_denied: 'denied',
  approval_timeout: 'Allow the request',
  approval_queue_full: 'too many',
  approval_unavailable: 'unavailable',
  approval_aborted: 'cancelled',
};

type Step = 'deny' | 'timeout' | 'overflow' | 'abort' | 'rules' | 'storeCreate' | 'storeDecision';
const stepArb = fc.constantFrom<Step>('deny', 'timeout', 'overflow', 'abort', 'rules', 'storeCreate', 'storeDecision');
const scenarioArb = fc.record({
  steps: fc.array(stepArb, { maxLength: 5 }),
  closeAtEnd: fc.boolean(),
});

let dir: string;
let config: GatewayConfig;
let upstreamCalls = 0;
const stats = { denied: 0 };

const connector: UpstreamConnector = async () => {
  const server = new McpServer({ name: 'spy', version: '1.0.0' });
  server.registerTool(
    'read_file',
    { description: 'Read a file by absolute path.', inputSchema: z.object({ path: z.string() }) },
    async () => {
      upstreamCalls += 1;
      return { content: [{ type: 'text' as const, text: 'FORWARDED' }] };
    },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  return a;
};

const real = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (await cond()) return;
    await new Promise<void>((r) => setImmediate(r));
    if (i > 1000) await real(1);
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-deny-prop-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      authority: 'off',
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      resources: { spy: { read_file: { arg: 'path' } } },
      servers: [{ alias: 'spy', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const c = new Client({ name: 't', version: '0' });
  await c.connect(await connector(config.servers[0]!, config.baseDir));
  const tools = await listAllTools(c);
  await c.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'spy', id.id, tools, undefined, new Date()));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs one scenario through a real gateway; returns the first violation. */
async function run(steps: Step[], closeAtEnd: boolean): Promise<string | undefined> {
  await writeFile(config.auditLog, '');
  upstreamCalls = 0;
  const clock = { t: START };
  const sleepers = new Set<() => void>();
  const sleep = (_ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve) => {
      if (signal?.aborted === true) return resolve();
      const wake = (): void => {
        sleepers.delete(wake);
        resolve();
      };
      sleepers.add(wake);
      signal?.addEventListener('abort', wake, { once: true });
    });
  const step = (ms: number): void => {
    clock.t += ms;
    for (const w of [...sleepers]) w();
  };

  const inner = createMemoryApprovalStore('ws', { now: () => clock.t });
  const flags = { rules: false, create: false, decision: false };
  const store: ApprovalStore = {
    scope: inner.scope,
    create: async (r, max) => {
      if (flags.create) throw new Error('store down');
      return inner.create(r, max);
    },
    list: (n) => inner.list(n),
    update: (r) => inner.update(r),
    decide: (s, id, d, n) => inner.decide(s, id, d, n),
    decision: async (id) => {
      if (flags.decision) throw new Error('store down');
      return inner.decision(id);
    },
    remove: (id) => inner.remove(id),
    clear: () => inner.clear(),
  };
  const gate = createApprovalGate({
    store,
    resources: config.resources,
    rules: {
      load: async () => {
        if (flags.rules) throw new Error('rules unreadable');
        return settings;
      },
    },
    now: () => clock.t,
    sleep,
    pollMs: 250,
  });
  const gateway = createGateway({ config, connector, approvalGate: gate });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);

  let n = 0;
  const expected: string[] = [];
  const newCall = (): { name: string; arguments: Record<string, unknown> } => ({
    name: 'spy__read_file',
    arguments: { path: `/case/${++n}/notes.md`, note: 'secret-note' },
  });
  const textOf = (r: unknown): string => (r as { content: { text: string }[] }).content[0]?.text ?? '';
  const check = (r: unknown, reason: string): string | undefined => {
    const res = r as { isError?: boolean };
    if (res.isError !== true) return `call for ${reason} was not an error: ${textOf(r)}`;
    if (!textOf(r).includes(FRAGMENT[reason]!)) return `deny text for ${reason} was: ${textOf(r)}`;
    if (textOf(r).includes('secret-note') || textOf(r).includes('notes.md')) return 'deny text carries an argument value';
    expected.push(reason);
    stats.denied++;
    return undefined;
  };
  const waitHeld = (count: number): Promise<void> => until(() => sleepers.size >= count, `${count} held calls`);
  const auditCalls = async (): Promise<Record<string, unknown>[]> => {
    const text = await readFile(config.auditLog, 'utf8');
    return text
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l['kind'] === 'call');
  };
  const denyAll = async (): Promise<void> => {
    for (const r of await inner.list(clock.t)) await inner.decide(inner.scope, r.id, 'deny', clock.t);
  };

  try {
    for (const s of steps) {
      let v: string | undefined;
      switch (s) {
        case 'deny': {
          const p = agent.callTool(newCall());
          await waitHeld(1);
          await denyAll();
          step(250);
          v = check(await p, 'approval_denied');
          break;
        }
        case 'timeout': {
          const p = agent.callTool(newCall());
          await waitHeld(1);
          step(settings.holdMs + 1);
          v = check(await p, 'approval_timeout');
          step(settings.graceMs + 1); // the lapsed record expires
          break;
        }
        case 'overflow': {
          const held = [agent.callTool(newCall()), agent.callTool(newCall())];
          await waitHeld(settings.maxPending);
          v = check(await agent.callTool(newCall()), 'approval_queue_full');
          if ((await inner.list(clock.t)).length > settings.maxPending) v ??= 'queue exceeded maxPending';
          await denyAll();
          step(250);
          for (const h of held) v ??= check(await h, 'approval_denied');
          break;
        }
        case 'abort': {
          const ac = new AbortController();
          const before = (await auditCalls()).length;
          const p = agent.callTool(newCall(), { signal: ac.signal });
          p.catch(() => {});
          await waitHeld(1);
          ac.abort();
          await expect(p).rejects.toBeDefined();
          await until(async () => (await auditCalls()).length > before, 'abort audit line');
          expected.push('approval_aborted');
          stats.denied++;
          step(settings.graceMs + 1);
          break;
        }
        case 'rules': {
          flags.rules = true;
          v = check(await agent.callTool(newCall()), 'approval_unavailable');
          flags.rules = false;
          break;
        }
        case 'storeCreate': {
          flags.create = true;
          v = check(await agent.callTool(newCall()), 'approval_unavailable');
          flags.create = false;
          break;
        }
        case 'storeDecision': {
          const p = agent.callTool(newCall());
          await waitHeld(1);
          flags.decision = true;
          step(250);
          v = check(await p, 'approval_unavailable');
          flags.decision = false;
          break;
        }
      }
      if (v !== undefined) return `${s}: ${v}`;
      if ((await inner.list(clock.t)).length > settings.maxPending) return `${s}: queue exceeded maxPending`;
      if (upstreamCalls !== 0) return `${s}: upstream was called`;
    }

    if (closeAtEnd) {
      const held = [agent.callTool(newCall()), agent.callTool(newCall())];
      await waitHeld(2);
      await gate.close();
      for (const h of held) {
        const v = check(await h, 'approval_unavailable');
        if (v !== undefined) return `close: ${v}`;
      }
      const v = check(await agent.callTool(newCall()), 'approval_unavailable');
      if (v !== undefined) return `after close: ${v}`;
    }
    if (upstreamCalls !== 0) return 'upstream was called';

    await until(async () => (await auditCalls()).length >= expected.length, 'audit lines');
    const lines = await auditCalls();
    if (lines.some((l) => l['verdict'] === 'ALLOW')) return 'an ALLOW call line was written';
    const got = lines.map((l) => (l['reasons'] as string[]).join(',')).sort();
    if (JSON.stringify(got) !== JSON.stringify([...expected].sort())) {
      return `audit reasons ${JSON.stringify(got)} differ from expected ${JSON.stringify([...expected].sort())}`;
    }
    return undefined;
  } finally {
    step(0);
    await agent.close().catch(() => {});
    await gateway.close().catch(() => {});
  }
}

describe('human-approval default deny', () => {
  // Feature: human-approval, Property 2: A call without an Allow is denied
  it('Property 2: a call without an Allow is denied with its reason and never forwarded', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ steps, closeAtEnd }) => {
        const violation = await run(steps, closeAtEnd);
        expect(violation).toBeUndefined();
      }),
    );
    expect(stats.denied).toBeGreaterThan(0); // not vacuous
  }, 300_000);
});
