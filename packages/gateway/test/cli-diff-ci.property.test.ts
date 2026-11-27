import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import type { CliDeps } from '../src/cli.js';
import type { UpstreamConnector } from '../src/upstream.js';

type ToolSet = Record<string, string>; // tool name -> description

const names = ['alpha', 'beta', 'gamma', 'delta'] as const;
const descs = ['one', 'two', 'three'] as const;

const toolSetArb: fc.Arbitrary<ToolSet> = fc
  .uniqueArray(fc.constantFrom(...names), { maxLength: names.length })
  .chain((ns) =>
    fc.tuple(...ns.map(() => fc.constantFrom(...descs))).map((ds) => Object.fromEntries(ns.map((n, i) => [n, ds[i]!]))),
  );

const scenarioArb = fc.record({
  approved: toolSetArb,
  live: toolSetArb,
  neverApproved: fc.boolean(),
  identityChanged: fc.boolean(),
  unreachable: fc.boolean(),
});

const sameSet = (a: ToolSet, b: ToolSet): boolean => {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
};

describe('diff --ci exit code', () => {
  // Feature: change-watch, Property 4: `diff --ci` exits non-zero if and only if the live tool set differs from the lockfile
  it('Property 4: exit 1 iff added/removed/changed tool, unapproved identity, or unreachable server; lock never written', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-ci-prop-'));
        try {
          await mkdir(path.join(dir, 'srv'));
          await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
          await writeFile(
            path.join(dir, 'uninvited.config.json'),
            JSON.stringify({
              version: 1,
              lockfile: 'uninvited.lock',
              auditLog: 'audit.jsonl',
              servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
            }),
          );
          let live: ToolSet = s.approved;
          let failing = false;
          const connector: UpstreamConnector = async () => {
            if (failing) throw new Error('boom');
            const server = new McpServer({ name: 'gen', version: '1.0.0' });
            for (const [n, d] of Object.entries(live)) server.registerTool(n, { description: d }, async () => ({ content: [] }));
            const [a, b] = InMemoryTransport.createLinkedPair();
            await server.connect(b);
            return a;
          };
          const run = async (args: string[]) => {
            const deps: CliDeps = { connector, cwd: dir, env: {} };
            return runCli(args, { stdout: () => {}, stderr: () => {} }, deps);
          };
          const lockPath = path.join(dir, 'uninvited.lock');

          if (!s.neverApproved) expect(await run(['approve', 'crypt'])).toBe(0);
          if (s.identityChanged) await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export const changed = 1;\n');
          live = s.live;
          failing = s.unreachable;

          const before = await readFile(lockPath, 'utf8').catch(() => undefined);
          const code = await run(['diff', '--ci']);
          const after = await readFile(lockPath, 'utf8').catch(() => undefined);

          const expected = s.neverApproved || s.identityChanged || s.unreachable || !sameSet(s.approved, s.live) ? 1 : 0;
          expect(code).toBe(expected);
          expect(after).toBe(before);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
    );
  }, 300_000);
});
