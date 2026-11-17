import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { serverIdentity } from '../src/index.js';
import type { ServerSpec } from '../src/index.js';

const hex64 = fc.stringMatching(/^[0-9a-f]{64}$/);
const segment = fc.stringMatching(/^[a-z0-9_]{1,6}$/);
const path = fc.array(segment, { minLength: 1, maxLength: 3 }).map((s) => s.join('/'));
const files = fc
  .uniqueArray(fc.record({ path, sha256: hex64 }), { selector: (f) => f.path, minLength: 1, maxLength: 6 });
const localSpec = fc.record({
  kind: fc.constant('local' as const),
  command: fc.string({ minLength: 1, maxLength: 8 }),
  args: fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 }),
  files,
});

function idOf(spec: ServerSpec): string {
  const r = serverIdentity(spec);
  if (!r.ok) throw new Error(`unexpected ${r.reason}`);
  return r.id;
}

describe('Property 3: Local identity covers every covered input', () => {
  // Feature: tool-identity, Property 3: Local identity covers every covered input
  // **Validates: Requirements 4.1, 4.2**
  it('is order-independent over files and sensitive to every covered input', () => {
    fc.assert(
      fc.property(localSpec, fc.integer(), (spec, seed) => {
        const base = idOf(spec);
        const shuffled = [...spec.files].sort((a, b) => ((a.path.length * 31 + seed) % 7) - ((b.path.length * 31 + seed) % 7)).reverse();
        expect(idOf({ ...spec, files: shuffled })).toBe(base);

        expect(idOf({ ...spec, command: `${spec.command}x` })).not.toBe(base);
        expect(idOf({ ...spec, args: [...spec.args, 'x'] })).not.toBe(base);
        if (spec.args.length > 0) {
          expect(idOf({ ...spec, args: spec.args.map((a, i) => (i === 0 ? `${a}x` : a)) })).not.toBe(base);
        }
        const reversed = [...spec.args].reverse();
        if (JSON.stringify(reversed) !== JSON.stringify(spec.args)) {
          expect(idOf({ ...spec, args: reversed })).not.toBe(base);
        }
        const [first, ...rest] = spec.files;
        expect(idOf({ ...spec, files: [{ path: `${first!.path}z`, sha256: first!.sha256 }, ...rest] })).not.toBe(base);
        expect(idOf({ ...spec, files: [{ path: first!.path, sha256: first!.sha256 === 'f'.repeat(64) ? '0'.repeat(64) : 'f'.repeat(64) }, ...rest] })).not.toBe(base);
        expect(idOf({ ...spec, files: [...spec.files, { path: 'added/extra-file', sha256: 'e'.repeat(64) }] })).not.toBe(base);
        if (rest.length > 0) expect(idOf({ ...spec, files: rest })).not.toBe(base);
      }),
    );
  });
});

const num = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 999 })).map(String);
const exactVersion = fc
  .tuple(num, num, num, fc.option(fc.stringMatching(/^[0-9A-Za-z]{1,5}(\.[0-9A-Za-z]{1,3}){0,2}$/), { nil: undefined }))
  .map(([a, b, c, pre]) => `${a}.${b}.${c}${pre === undefined ? '' : `-${pre}`}`);
const nonExact = fc.oneof(
  fc.constantFrom('latest', 'next', '^1.2.3', '~1.2', '1.x', '1.2.x', '>=1', '1.2', '1', ' ', '*', '1.2.3 - 2.0.0', 'v1.2.3', '01.2.3'),
  fc.tuple(num, num, num).map(([a, b, c]) => `^${a}.${b}.${c}`),
  fc.tuple(num, num).map(([a, b]) => `${a}.${b}`),
  fc.tuple(num, num, num).map(([a, b, c]) => `${a}.${b}.${c}+build`),
);
const pkgName = fc.oneof(
  fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
  fc.tuple(fc.stringMatching(/^[a-z][a-z0-9-]{0,5}$/), fc.stringMatching(/^[a-z][a-z0-9-]{0,5}$/)).map(([s, n]) => `@${s}/${n}`),
);

describe('Property 4: The npx pin accepts exactly exact versions', () => {
  // Feature: tool-identity, Property 4: The npx pin accepts exactly exact versions
  // **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 6.1, 6.2, 6.3**
  it('accepts every exact semver version', () => {
    fc.assert(
      fc.property(pkgName, exactVersion, (name, version) => {
        const r = serverIdentity({ kind: 'npx', command: 'npx', args: ['-y', `${name}@${version}`] });
        expect(r.ok).toBe(true);
      }),
    );
  });

  it('rejects every non-exact version, and a missing version, with a reason code', () => {
    fc.assert(
      fc.property(pkgName, fc.option(nonExact, { nil: undefined }), (name, version) => {
        const arg = version === undefined ? name : `${name}@${version}`;
        const r = serverIdentity({ kind: 'npx', command: 'npx', args: [arg] });
        expect(r.ok).toBe(false);
        if (!r.ok) {
          if (version === undefined) expect(r.reason).toBe('npx_version_missing');
          else if (version === 'latest') expect(r.reason).toBe('npx_version_latest');
          else expect(r.reason).toMatch(/^npx_version_(range|not_exact)$/);
        }
      }),
    );
  });
});
