import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { StdioServerConfig } from '../src/config.js';
import { npxPinWarning, suggestIdentityDir } from '../src/pin-defaults.js';
import type { PinFs } from '../src/pin-defaults.js';

const ROOT = path.resolve('/uninvited-ws');
const OUTSIDE = path.resolve('/uninvited-outside');
const LINK = path.join(ROOT, 'link');

/** In-memory file system: files are listed, directories are their ancestors, `link` points outside. */
function fakeFs(files: string[]): PinFs {
  const fileSet = new Set(files);
  const dirs = new Set<string>([ROOT, OUTSIDE]);
  for (const f of files) {
    let d = path.dirname(f);
    while (!dirs.has(d) && d !== path.dirname(d)) {
      dirs.add(d);
      d = path.dirname(d);
    }
  }
  const resolveLink = (p: string): string =>
    p === LINK || p.startsWith(LINK + path.sep) ? path.join(OUTSIDE, p.slice(LINK.length)) : p;
  return {
    async realpath(p) {
      const r = resolveLink(path.resolve(p));
      if (!fileSet.has(r) && !dirs.has(r)) throw new Error('ENOENT');
      return r;
    },
    async kind(p) {
      const abs = path.resolve(p);
      if (abs === LINK) return 'symlink';
      const r = resolveLink(abs);
      if (fileSet.has(r)) return 'file';
      if (dirs.has(r)) return 'dir';
      return undefined;
    },
    async readdir(p) {
      const r = resolveLink(path.resolve(p));
      const names = new Set<string>();
      for (const entry of [...fileSet, ...dirs]) {
        if (path.dirname(entry) === r && entry !== r) names.add(path.basename(entry));
      }
      return [...names];
    },
  };
}

const seg = fc.constantFrom('a', 'b', 'c', 'src');
const relDir = fc.array(seg, { minLength: 0, maxLength: 3 });

const stdio = (command: string, args: string[], extra: Partial<StdioServerConfig> = {}): StdioServerConfig => ({
  alias: 'srv',
  transport: 'stdio',
  command,
  args,
  ...extra,
});

describe('pin helper properties', () => {
  // Feature: response-guards, Property 19: Suggested identityDir stays inside the workspace
  // **Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.7**
  it('Property 19: suggested identityDir stays inside the workspace', async () => {
    const hops = fc.array(fc.constantFrom('a', 'b', 'src', '..', '../..', 'link', '../../uninvited-outside'), {
      maxLength: 4,
    });
    await fc.assert(
      fc.asyncProperty(
        relDir,
        fc.array(relDir, { maxLength: 3 }),
        hops,
        fc.boolean(),
        async (scriptDir, pkgDirs, scriptHops, useOutsideScript) => {
          const files = [
            path.join(ROOT, ...scriptDir, 'main.js'),
            path.join(OUTSIDE, 'main.js'),
            path.join(OUTSIDE, 'package.json'),
            path.join(ROOT, 'link', 'main.js'),
            ...pkgDirs.map((d) => path.join(ROOT, ...d, 'package.json')),
          ];
          const fs = fakeFs(files);
          const script = useOutsideScript
            ? [...scriptHops, 'main.js'].join('/')
            : [...scriptDir, ...scriptHops, 'main.js'].join('/');
          const result = await suggestIdentityDir(stdio('node', [script]), ROOT, fs);
          if (!result.ok) return;
          expect(path.isAbsolute(result.dir)).toBe(false);
          expect(result.dir.split(/[\\/]/)).not.toContain('..');
          const real = await fs.realpath(path.resolve(ROOT, result.dir));
          const rel = path.relative(ROOT, real);
          expect(rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))).toBe(true);
        },
      ),
    );
  });

  // Feature: response-guards, Property 19: Suggested identityDir stays inside the workspace
  // **Validates: Requirements 10.3, 10.4**
  it('Property 19: a script reached through a link out of the workspace is refused', async () => {
    const fs = fakeFs([path.join(OUTSIDE, 'main.js'), path.join(OUTSIDE, 'package.json')]);
    const result = await suggestIdentityDir(stdio('node', ['link/main.js']), ROOT, fs);
    expect(result.ok).toBe(false);
  });

  // Feature: response-guards, Property 20: Unpinned package detection
  // **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.7**
  it('Property 20: unpinned package detection', () => {
    const name = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
    const pkgName = fc.oneof(name, fc.tuple(name, name).map(([s, n]) => `@${s}/${n}`));
    const exact = fc
      .tuple(fc.nat(99), fc.nat(99), fc.nat(99), fc.option(fc.constantFrom('beta.1', 'rc.2'), { nil: undefined }))
      .map(([a, b, c, pre]) => `${a}.${b}.${c}${pre ? `-${pre}` : ''}`);
    const loose = fc.constantFrom('latest', '^1.2.3', '~1.2.3', '1', '1.2', '*', 'next', '>=1.0.0');
    const version = fc.oneof(
      exact.map((v) => ({ v, pinned: true })),
      loose.map((v) => ({ v, pinned: false })),
      fc.constant({ v: undefined, pinned: false }),
    );
    const launcher = fc.constantFrom(
      { command: 'npx', pre: [] as string[] },
      { command: 'npx.cmd', pre: [] as string[] },
      { command: 'bunx', pre: [] as string[] },
      { command: 'pnpm', pre: ['dlx'] },
    );
    const opts = fc.array(fc.constantFrom('-y', '--yes', '--quiet'), { maxLength: 2 });
    fc.assert(
      fc.property(launcher, opts, pkgName, version, fc.array(name, { maxLength: 2 }), (l, o, p, ver, rest) => {
        const spec = ver.v === undefined ? p : `${p}@${ver.v}`;
        const server = stdio(l.command, [...l.pre, ...o, spec, ...rest], { env: { TOKEN: 'sekret-value-1' } });
        const w = npxPinWarning(server);
        if (ver.pinned) {
          expect(w).toBeUndefined();
        } else {
          expect(w).toBeDefined();
          expect(w?.pkg).toBe(p);
          expect(w?.alias).toBe('srv');
          expect(JSON.stringify(w)).not.toContain('sekret-value-1');
        }
      }),
    );
  });

  // Feature: response-guards, Property 20: Unpinned package detection
  // **Validates: Requirements 11.1**
  it('Property 20: other commands and http servers never warn', () => {
    fc.assert(
      fc.property(fc.constantFrom('node', 'python', 'pnpm', 'uvx'), fc.array(fc.constantFrom('x', 'run', 'pkg'), { maxLength: 3 }), (cmd, args) => {
        expect(npxPinWarning(stdio(cmd, args))).toBeUndefined();
      }),
    );
    expect(npxPinWarning({ alias: 'h', transport: 'http', url: 'https://example.com/mcp' })).toBeUndefined();
  });
});
