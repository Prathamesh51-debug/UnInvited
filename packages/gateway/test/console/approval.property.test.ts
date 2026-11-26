import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { loadConfig } from '../../src/config.js';
import { createToolsModule } from '../../src/console/local/tools.js';
import { ConsoleError } from '../../src/console/types.js';
import { createGateway } from '../../src/proxy.js';
import type { UpstreamConnector } from '../../src/upstream.js';
import { resolveIdentity } from '../../src/upstream.js';

const NAMES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'] as const;

interface ToolCase {
  approve: boolean;
  mutate: string | undefined;
  reapprove: boolean;
}

const caseArb = fc.record({
  approve: fc.boolean(),
  mutate: fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: undefined }),
  reapprove: fc.boolean(),
});
const casesArb = fc.array(caseArb, { minLength: 1, maxLength: NAMES.length });

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ConsoleError) return e.code;
    throw e;
  }
  return 'none';
}

async function runCase(cases: ToolCase[]): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-approval-prop-'));
  try {
    await mkdir(path.join(dir, 'srv'));
    await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
    const configPath = path.join(dir, 'uninvited.config.json');
    const lockPath = path.join(dir, 'uninvited.lock');
    await writeFile(
      configPath,
      JSON.stringify({
        version: 1,
        lockfile: 'uninvited.lock',
        auditLog: 'audit.jsonl',
        servers: [{ alias: 'up', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
      }),
    );
    const names = cases.map((_, i) => NAMES[i]!);
    const descriptions = new Map<string, string>(names.map((n) => [n, `${n} v0`]));
    const counts = new Map<string, number>(names.map((n) => [n, 0]));

    // A fresh in-memory upstream per connection, built from the current descriptions.
    const connector: UpstreamConnector = async () => {
      const server = new McpServer({ name: 'fake', version: '0' });
      for (const n of names) {
        server.registerTool(
          n,
          { description: descriptions.get(n)!, inputSchema: z.object({ path: z.string().optional() }) },
          async () => {
            counts.set(n, (counts.get(n) ?? 0) + 1);
            return { content: [{ type: 'text' as const, text: 'ok' }] };
          },
        );
      }
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      return a;
    };

    const config = await loadConfig(configPath);
    const mod = createToolsModule({ loadConfig: () => loadConfig(configPath), connector });
    const id = await resolveIdentity(config.servers[0]!, config.baseDir, connector);
    if (!id.ok) throw new Error('identity');
    await mod.approveIdentity('up', id.id);

    // Model: tool name -> approved fingerprint, taken from what the console showed.
    const viewed = new Map<string, string>();
    for (const t of await mod.listTools('up')) viewed.set(t.name, t.fingerprint);
    const approvedFp = new Map<string, string>();
    for (const [i, c] of cases.entries()) {
      if (!c.approve) continue;
      const n = names[i]!;
      await mod.approveTool('up', n, viewed.get(n)!);
      approvedFp.set(n, viewed.get(n)!);
    }

    // Later description changes.
    const mutated = new Set<string>();
    for (const [i, c] of cases.entries()) {
      const n = names[i]!;
      if (c.mutate !== undefined && c.mutate !== descriptions.get(n)) {
        descriptions.set(n, c.mutate);
        mutated.add(n);
      }
    }

    const gateway = createGateway({
      config,
      connector,
      authority: () => ({ verdict: 'ALLOW', reasons: ['ok'] }),
    });
    await gateway.start();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await gateway.connect(b);
    const agent = new Client({ name: 'agent', version: '0' });
    await agent.connect(a);

    // Calls every tool once; a tool is forwarded exactly when its approved fingerprint is its current one.
    const check = async (current: Map<string, string>, label: string): Promise<void> => {
      for (const n of names) {
        const before = counts.get(n) ?? 0;
        const res = await agent.callTool({ name: `up__${n}`, arguments: {} });
        const allowed = approvedFp.get(n) !== undefined && approvedFp.get(n) === current.get(n);
        expect(counts.get(n)! - before, `${label}: forwards of ${n}`).toBe(allowed ? 1 : 0);
        if (allowed) expect(res.isError, `${label}: ${n} isError`).not.toBe(true);
        else expect(res.isError, `${label}: ${n} isError`).toBe(true);
      }
    };

    try {
      const afterChange = new Map<string, string>();
      for (const t of await mod.listTools('up')) {
        afterChange.set(t.name, t.fingerprint);
        const wasApproved = approvedFp.has(t.name);
        if (mutated.has(t.name) && wasApproved) expect(t.state).toBe('changed');
        if (!mutated.has(t.name) && wasApproved) expect(t.state).toBe('approved');
        if (!wasApproved) expect(t.state).toBe('new');
      }
      await check(afterChange, 'after change');

      // A stale approval of a changed tool (the fingerprint the user saw before) writes nothing.
      const lockBefore = await readFile(lockPath, 'utf8');
      for (const n of mutated) {
        expect(await codeOf(mod.approveTool('up', n, viewed.get(n)!))).toBe('changed_since_viewed');
      }
      expect(await readFile(lockPath, 'utf8')).toBe(lockBefore);
      await check(afterChange, 'after stale approvals');

      // Re-approval of the current fingerprint lets exactly those tools through again.
      for (const [i, c] of cases.entries()) {
        const n = names[i]!;
        if (!c.reapprove || !mutated.has(n)) continue;
        await mod.approveTool('up', n, afterChange.get(n)!);
        approvedFp.set(n, afterChange.get(n)!);
      }
      await check(afterChange, 'after re-approval');
    } finally {
      await agent.close();
      await gateway.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('local-console approval', () => {
  // Feature: local-console, Property 4: Approval allows exactly the approved fingerprints
  // **Validates: Requirements 6.3, 6.4, 6.6**
  it('Property 4: the gateway forwards a call only for a tool approved at its current fingerprint', async () => {
    await fc.assert(fc.asyncProperty(casesArb, async (cases) => runCase(cases)));
  }, 300_000);
});
