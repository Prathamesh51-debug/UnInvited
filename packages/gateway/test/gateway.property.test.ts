import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { ToolDefinition } from '@uninvited/core';
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import * as z from 'zod/v4';
import type { AuditEvent } from '../src/audit.js';
import { createAuthorityCheck } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import { readLock, writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import { resolveIdentity } from '../src/upstream.js';

const TOOLS = ['t1', 't2', 't3'] as const;
type ToolName = (typeof TOOLS)[number];

type TokenKind = 'broad' | 'narrow';

interface Model {
  token: TokenKind;
  current: Record<ToolName, number>;
  approved: Record<ToolName, number | undefined>;
}

interface Real {
  agent: Client;
  counter: { calls: number };
  changeTool: (tool: ToolName, description: string) => Promise<void>;
  approve: () => Promise<void>;
  setToken: (kind: TokenKind) => void;
  nextText: () => string;
}

class List implements fc.AsyncCommand<Model, Real> {
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    const listed = (await real.agent.listTools()).tools.map((t) => t.name).sort();
    // Authority is on in this harness, so the gateway-owned reserved tool is always listed, never an upstream one.
    const expected = [
      'uninvited__narrow',
      ...TOOLS.filter((t) => model.approved[t] === model.current[t]).map((t) => `up__${t}`),
    ].sort();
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
    const res = await real.agent.callTool({ name: `up__${this.tool}`, arguments: { path: '/case/42/x' } });
    const forwarded =
      model.approved[this.tool] === model.current[this.tool] && (model.token === 'broad' || this.tool !== 't1');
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

class SetToken implements fc.AsyncCommand<Model, Real> {
  readonly kind: TokenKind;
  constructor(kind: TokenKind) {
    this.kind = kind;
  }
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    real.setToken(this.kind);
    model.token = this.kind;
  }
  toString(): string {
    return `SetToken(${this.kind})`;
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
      resources: { up: { t1: { arg: 'path' }, t2: { arg: 'path' }, t3: { arg: 'path' } } },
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
      upstream.registerTool(t, { description: `${t} v0`, inputSchema: z.object({ path: z.string().optional() }) }, async () => {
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

  const SESSION = 'session-abcdef12';
  const authority = await createAuthority();
  const keys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys'));
  const mint = (tools: string[]): string =>
    authority.serialize(
      authority.invite(keys.privateKey, {
        tools,
        resourcePrefixes: ['/case/42/'],
        expiresAt: new Date(Date.now() + 3600_000),
        session: SESSION,
      }),
    );
  const tokens: Record<TokenKind, string> = {
    broad: mint(TOOLS.map((t) => `up__${t}`)),
    narrow: mint(['up__t2', 'up__t3']),
  };
  let currentToken = tokens.broad;
  const check = createAuthorityCheck({
    authority,
    rootPublicKey: keys.publicKey,
    resources: config.resources,
    getToken: () => currentToken,
    session: SESSION,
    now: () => new Date(),
  });

  const gateway = createGateway({ config, connector, audit, authority: check });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);

  let n = 0;
  const real: Real = {
    agent,
    counter,
    setToken(kind) {
      currentToken = tokens[kind];
    },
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
  // Feature: authority, Property 5: P3 The gateway forwards only when both checks pass
  it('P3: the gateway forwards only when the pin is approved, unchanged, and the token allows the tool', async () => {
    const commands = fc.commands(
      [
        fc.constant(new List()),
        fc.constantFrom(...TOOLS).map((t) => new Call(t)),
        fc.constantFrom(...TOOLS).map((t) => new Change(t)),
        fc.constant(new Approve()),
        fc.constantFrom<TokenKind>('broad', 'narrow').map((k) => new SetToken(k)),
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
            token: 'broad',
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
