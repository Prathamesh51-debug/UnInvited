import { access, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { rm } from 'node:fs/promises';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uninvited-clitest-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (l: string) => out.push(l), stderr: (l: string) => err.push(l) } };
}

describe('scenario CLI', () => {
  it('runs a known scenario: exit 0, one line per step, no leftover directories', async () => {
    const t = io();
    let seen: string | undefined;
    const code = await main(['legit-delegation'], t.io, {
      tmpRoot: root,
      run: async (name, opts) => {
        seen = opts.baseDir;
        await access(path.dirname(opts.baseDir));
        return { scenario: name, title: 'T', allowed: 0, denied: 0, steps: [
          { index: 0, op: 'approve', label: 'approve', reasons: [], audit: [] },
        ] };
      },
    });
    expect(code).toBe(0);
    expect(t.out[0]).toBe('#0 approve');
    expect(t.err).toEqual([]);
    expect(seen).toBeDefined();
    expect(await readdir(root)).toEqual([]);
  });

  it('missing and unknown names exit 2 with usage on stderr and empty stdout', async () => {
    for (const argv of [[], ['nope'], ['__proto__']]) {
      const t = io();
      expect(await main(argv, t.io, { tmpRoot: root })).toBe(2);
      expect(t.out).toEqual([]);
      expect(t.err[0]).toContain('usage: pnpm scenario');
    }
    expect(await readdir(root)).toEqual([]);
  });

  it('a thrown error exits 1 and cleans up', async () => {
    const t = io();
    const code = await main(['legit-delegation'], t.io, {
      tmpRoot: root,
      run: async () => {
        throw new Error('boom token-secret');
      },
    });
    expect(code).toBe(1);
    expect(t.out).toEqual([]);
    expect(t.err.join('')).not.toContain('token-secret');
    expect(await readdir(root)).toEqual([]);
  });

  it('real run prints no token text and removes its directories', async () => {
    const t = io();
    const code = await main(['escalation-attempt'], t.io, { tmpRoot: root });
    expect(code).toBe(0);
    const text = t.out.join('\n');
    expect(text).toContain('authority_denied');
    expect(text).not.toContain('(ok)');
    expect(text).not.toMatch(/[A-Za-z0-9_-]{60,}/);
    expect(await readdir(root)).toEqual([]);
  });
});
