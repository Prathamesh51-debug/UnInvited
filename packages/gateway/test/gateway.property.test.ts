import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { ToolDefinition } from '@uninvited/core';
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import * as z from 'zod/v4';
import type { AuditEvent } from '../src/audit.js';
import { parseConfig } from '../src/config.js';
import { readLock, writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import { resolveIdentity } from '../src/upstream.js';

const TOOLS = ['t1', 't2', 't3'] as const;
type ToolName = (typeof TOOLS)[number];

interface Model {
  current: Record<ToolName, number>;
  approved: Record<ToolName, number | undefined>;
}

interface Real {
  agent: Client;
  counter: { calls: number };
  changeTool: (tool: ToolName, description: string) => Promise<void>;
  approve: () => Promise<void>;
  nextText: () => string;
}

class List implements fc.AsyncCommand<Model, Real> {
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    const listed = (await real.agent.listTools()).tools.map((t) => t.name).sort();
    const expected = TOOLS.filter((t) => model.approved[t] === model.current[t]).map((t) => `up__${t}`);
    expect(listed).toEqual(expected);
  }
  toString(): string {
    return 'List';
  }
}

class Call implements fc.AsyncCommand<Model, Real> {
  readonly tool: ToolName;
  constructor(tool: ToolName) {
    this.tool = tool;
  }
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    const before = real.counter.calls;
    const res = await real.agent.callTool({ name: `up__${this.tool}`, arguments: {} });
    const forwarded = model.approved[this.tool] === model.current[this.tool];
    expect(real.counter.calls - before).toBe(forwarded ? 1 : 0);
    if (!forwarded) expect(res.isError).toBe(true);
    else expect(res.isError).not.toBe(true);
  }
  toString(): string {
    return `Call(${this.tool})`;
  }
}

class Change implements fc.AsyncCommand<Model, Real> {
  readonly tool: ToolName;
  constructor(tool: ToolName) {
    this.tool = tool;
  }
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    model.current[this.tool] += 1;
    await real.changeTool(this.tool, real.nextText());
  }
  toString(): string {
    return `Change(${this.tool})`;
  }
}

class Approve implements fc.AsyncCommand<Model, Real> {
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    await real.approve();
    for (const t of TOOLS) model.approved[t] = model.current[t];
  }
  toString(): string {
    return 'Approve';
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function setup(dir: string): Promise<{ real: Real; close: () => Promise<void> }> {
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'up', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  const counter = { calls: 0 };
  const upstream = new McpServer({ name: 'fake', version: '0' });
  const handles = new Map<ToolName, { update(u: { description: string }): void }>();
  for (const t of TOOLS) {
    handles.set(
      t,
      upstream.registerTool(t, { description: `${t} v0`, inputSchema: z.object({}) }, async () => {
        counter.calls += 1;
        return { content: [{ type: 'text' as const, text: 'ok' }] };
      }),
    );
  }

  let lastTools: ToolDefinition[] = [];
  const connector = async (): Promise<Transport> => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await upstream.connect(b);
    const t: Transport = {
      start: () => a.start(),
      close: () => a.close(),
      send: (message, options) => a.send(message, options),
    };
    Object.defineProperty(t, 'onmessage', {
      set(fn: Transport['onmessage']) {
        a.onmessage = (message, extra) => {
          const result = (message as { result?: { tools?: ToolDefinition[] } }).result;
          if (result?.tools !== undefined) lastTools = result.tools;
          fn?.(message, extra);
        };
      },
    });
    Object.defineProperty(t, 'onclose', { set: (fn) => void (a.onclose = fn) });
    Object.defineProperty(t, 'onerror', { set: (fn) => void (a.onerror = fn) });
    return t;
  };

  let refreshes = 0;
  const audit = {
    async write(e: AuditEvent): Promise<void> {
      if (e.kind === 'refresh') refreshes += 1;
    },
  };

  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'up', id.id, [], undefined, new Date()));

  const gateway = createGateway({ config, connector, audit });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);

  let n = 0;
  const real: Real = {
    agent,
    counter,
    nextText: () => `fresh description ${(n += 1)}`,
    async changeTool(tool, description) {
      const before = refreshes;
      handles.get(tool)!.update({ description });
      for (let i = 0; i < 500 && refreshes === before; i += 1) await sleep(2);
      await gateway.idle();
    },
    async approve() {
      await agent.listTools(); // makes the gateway list the upstream, refreshing lastTools
      const lock = await readLock(config.lockfile);
      await writeLockAtomic(config.lockfile, approveServer(lock, 'up', id.id, lastTools, undefined, new Date()));
    },
  };
  return {
    real,
    close: async () => {
      await agent.close();
      await gateway.close();
    },
  };
}

describe('gateway model', () => {
  // Feature: gateway-pinning, Property 1: P3 The gateway forwards only approved, unchanged tools
  it('P3: the gateway forwards only approved, unchanged tools', async () => {
    const commands = fc.commands(
      [
        fc.constant(new List()),
        fc.constantFrom(...TOOLS).map((t) => new Call(t)),
        fc.constantFrom(...TOOLS).map((t) => new Change(t)),
        fc.constant(new Approve()),
      ],
      { maxCommands: 20 },
    );
    await fc.assert(
      fc.asyncProperty(commands, async (cmds) => {
        const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-p3-'));
        let ctx: Awaited<ReturnType<typeof setup>> | undefined;
        try {
          ctx = await setup(dir);
          const real = ctx.real;
          const model: Model = {
            current: { t1: 0, t2: 0, t3: 0 },
            approved: { t1: undefined, t2: undefined, t3: undefined },
          };
          await fc.asyncModelRun(() => ({ model, real }), cmds);
        } finally {
          await ctx?.close();
          await rm(dir, { recursive: true, force: true });
        }
      }),
    );
  }, 120_000);
});
