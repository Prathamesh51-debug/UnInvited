// Shared by the reserved-narrow property tests: a real gateway over InMemoryTransport with the
// `uninvited__narrow` deps held in one mutable object, so a test swaps the token and stores per run.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import * as z from 'zod/v4';
import type { AuditEvent } from '../src/audit.js';
import { createAuthorityCheck } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvent } from '../src/events.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import type { NarrowDeps } from '../src/reserved-narrow.js';
import { createMemoryRevocationStore } from '../src/revocation-store.js';
import { createMemoryUsageStore } from '../src/usage-store.js';

export const NOW = new Date('2026-12-01T12:00:00Z');
export const SESSION = 'session-AAAA1111';
export const OTHER_SESSION = 'session-BBBB2222';
export const CALL_TIMEOUT_MS = 15_000;

type Keys = Awaited<ReturnType<typeof loadOrCreateRootKey>>;

export interface Harness {
  authority: Authority;
  /** An authority whose clock is two hours earlier; mints tokens that are already expired at NOW. */
  pastAuthority: Authority;
  keys: Keys;
  otherKeys: Keys;
  deps: NarrowDeps;
  agent: Client;
  events: GatewayEvent[];
  audits: AuditEvent[];
  /** Counts of authority.narrow / authority.serialize calls made through `deps.authority`. */
  calls: { narrow: number; serialize: number };
  /** The agent's `uninvited__narrow` call; returns the text and the error flag. */
  narrow(args: unknown): Promise<{ isError: boolean; text: string }>;
  reset(): void;
  close(): Promise<void>;
}

export async function createHarness(): Promise<Harness> {
  const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-narrow-prop-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      resources: { spy: { read_file: { arg: 'path' } } },
      servers: [{ alias: 'spy', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  await writeLockAtomic(config.lockfile, { version: 1, servers: {} });

  const authority = await createAuthority({ now: () => NOW });
  const pastAuthority = await createAuthority({ now: () => new Date(NOW.getTime() - 2 * 3600_000) });
  const keys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys'));
  const otherKeys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys-other'));

  const calls = { narrow: 0, serialize: 0 };
  const spied: Authority = {
    ...authority,
    narrow: (t, s) => {
      calls.narrow += 1;
      return authority.narrow(t, s);
    },
    serialize: (t) => {
      calls.serialize += 1;
      return authority.serialize(t);
    },
  };
  const deps: NarrowDeps = {
    authority: spied,
    rootPublicKey: keys.publicKey,
    getToken: () => undefined,
    session: SESSION,
    now: () => NOW,
    usageStore: createMemoryUsageStore(),
    revocationStore: createMemoryRevocationStore(),
  };

  const events: GatewayEvent[] = [];
  const audits: AuditEvent[] = [];
  const bus = createGatewayEvents();
  bus.subscribe((e) => {
    events.push(e);
  });
  const audit = {
    async write(e: AuditEvent): Promise<void> {
      audits.push(e);
    },
  };

  const up = new McpServer({ name: 'spy', version: '1.0.0' });
  up.registerTool(
    'read_file',
    { description: 'Read a file by absolute path.', inputSchema: z.object({ path: z.string() }) },
    async () => ({ content: [{ type: 'text' as const, text: 'FORWARDED' }] }),
  );
  const check = createAuthorityCheck({
    authority,
    rootPublicKey: keys.publicKey,
    resources: config.resources,
    getToken: () => deps.getToken(),
    session: SESSION,
    now: () => NOW,
  });
  const gateway: Gateway = createGateway({
    config,
    connector: async () => {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await up.connect(b);
      return a;
    },
    audit,
    events: bus,
    authority: check,
    narrow: deps,
    now: () => NOW,
  });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);

  return {
    authority,
    pastAuthority,
    keys,
    otherKeys,
    deps,
    agent,
    events,
    audits,
    calls,
    async narrow(args) {
      try {
        const res = (await agent.callTool(
          { name: 'uninvited__narrow', arguments: args as Record<string, unknown> },
          { timeout: CALL_TIMEOUT_MS },
        )) as { isError?: boolean; content?: { type: string; text?: string }[] };
        return { isError: res.isError === true, text: (res.content ?? []).map((c) => c.text ?? '').join('\n') };
      } catch (e) {
        // A protocol-level error is still a refusal; its message is part of what must stay token-free.
        return { isError: true, text: e instanceof Error ? e.message : String(e) };
      }
    },
    reset() {
      events.length = 0;
      audits.length = 0;
      calls.narrow = 0;
      calls.serialize = 0;
      deps.usageStore = createMemoryUsageStore();
      deps.revocationStore = createMemoryRevocationStore();
      deps.getToken = () => undefined;
    },
    async close() {
      await agent.close().catch(() => {});
      await gateway.close().catch(() => {});
      await rm(dir, { recursive: true, force: true });
    },
  };
}
