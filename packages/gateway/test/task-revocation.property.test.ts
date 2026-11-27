import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { runCli } from '../src/cli.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const IDS = ['1.1', '2.1', '3.1', '4.1'] as const;
type TaskId = (typeof IDS)[number];
const dirOf = (id: TaskId) => `packages/t${id.replace('.', '-')}/src/`;
const TASKS = IDS.flatMap((id, i) => [`- [ ] ${i + 1}. Task ${id}`, `  - [ ] ${id} Edit`, `    - Touch \`${dirOf(id)}x.ts\``]).join('\n') + '\n';

type Op = { kind: 'start'; id: TaskId } | { kind: 'end' };
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...IDS).map((id) => ({ kind: 'start' as const, id })) },
  { weight: 2, arbitrary: fc.constant({ kind: 'end' as const }) },
);

let authority: Authority;
let base: string;
let keyDir: string;
beforeAll(async () => {
  authority = await createAuthority({ now: () => NOW });
  base = await mkdtemp(path.join(tmpdir(), 'uninvited-taskrev-'));
  keyDir = path.join(base, 'keys');
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('task revocation properties', () => {
  // Feature: kiro-task-invitations, Property 3: A revoked task token is denied
  // **Validates: Requirements 5.1, 5.2, 4.7**
  it('Property 3: a revoked task token is denied and the current task token still works', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 8 }), async (ops) => {
        const root = await mkdtemp(path.join(base, 'run-'));
        try {
          await writeFile(path.join(root, 'tasks.md'), TASKS);
          await writeFile(
            path.join(root, 'uninvited.config.json'),
            JSON.stringify({ version: 1, servers: [{ alias: 'x', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }] }),
          );
          const cfg = ['--config', path.join(root, 'uninvited.config.json'), '--key-dir', keyDir];
          const run = async (args: string[]) => {
            let out = '';
            const code = await runCli(args, { stdout: (s) => (out += s), stderr: () => undefined }, { cwd: root, keyDir, now: () => NOW, authority });
            return { code, out };
          };
          const verdict = async (token: string, id: TaskId) => (await run(['check', token, 'kiro__write', `/${dirOf(id)}a.ts`, ...cfg])).out.split(/\s/)[0];
          const readToken = () => readFile(path.join(root, '.uninvited', 'task-token'), 'utf8').then((t) => t.trim());

          const minted: { token: string; id: TaskId; revoked: boolean }[] = [];
          let active: (typeof minted)[number] | undefined;
          for (const op of ops) {
            if (op.kind === 'start') {
              if (active) active.revoked = true; // a leftover token is revoked by the next start
              expect((await run(['task-start', path.join(root, 'tasks.md'), op.id, ...cfg])).code).toBe(0);
              active = { token: await readToken(), id: op.id, revoked: false };
              minted.push(active);
            } else {
              expect((await run(['task-end', ...cfg])).code).toBe(0);
              if (active) active.revoked = true;
              active = undefined;
            }
            if (active) {
              expect(await verdict(active.token, active.id)).toBe('ALLOW');
              const other = IDS.find((i) => i !== active!.id)!;
              expect(await verdict(active.token, other)).toBe('DENY');
            }
          }
          for (const m of minted) expect(await verdict(m.token, m.id)).toBe(m.revoked ? 'DENY' : 'ALLOW');
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }),
    );
  }, 600_000);
});
