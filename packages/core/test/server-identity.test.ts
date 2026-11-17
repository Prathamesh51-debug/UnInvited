import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverIdentity } from '../src/index.js';
import type { ServerSpec } from '../src/index.js';

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

function npx(...args: string[]): ServerSpec {
  return { kind: 'npx', command: 'npx', args };
}
function reason(spec: ServerSpec): string {
  const r = serverIdentity(spec);
  return r.ok ? 'ok' : r.reason;
}
function local(files: { path: string; sha256: string }[]): ServerSpec {
  return { kind: 'local', command: 'node', args: ['server.mjs'], files };
}

describe('serverIdentity', () => {
  it('local: known answer over the canonical record', () => {
    const r = serverIdentity(local([{ path: 'b.mjs', sha256: H2 }, { path: 'a.mjs', sha256: H1 }]));
    const text =
      `{"args":["server.mjs"],"command":"node","files":[{"path":"a.mjs","sha256":"${H1}"},` +
      `{"path":"b.mjs","sha256":"${H2}"}],"kind":"local","v":1}`;
    const expected = `sha256:${createHash('sha256').update(text).digest('hex')}`;
    expect(r).toEqual({ ok: true, id: expected, caveats: [] });
  });

  it.each([
    ['npx_package_missing', npx('-y')],
    ['npx_unsupported_flag', npx('-p', 'evil@1.0.0', 'x@1.0.0')],
    ['npx_version_missing', npx('pkg')],
    ['npx_version_latest', npx('pkg@latest')],
    ['npx_version_range', npx('pkg@^1.2.3')],
    ['npx_version_range', npx('pkg@1.2')],
    ['npx_version_range', npx('pkg@1.x')],
    ['npx_version_not_exact', npx('pkg@next')],
    ['local_files_empty', local([])],
    ['file_path_invalid', local([{ path: '../x', sha256: H1 }])],
    ['file_path_duplicate', local([{ path: 'a', sha256: H1 }, { path: 'a', sha256: H2 }])],
    ['file_digest_invalid', local([{ path: 'a', sha256: 'ABC' }])],
    ['remote_url_invalid', { kind: 'remote', url: 'ftp://x.test/', toolFingerprints: [] }],
    ['remote_url_invalid', { kind: 'remote', url: 'not a url', toolFingerprints: [] }],
  ] as [string, ServerSpec][])('rejects with %s', (code, spec) => {
    expect(reason(spec)).toBe(code);
  });

  it('npx: accepts scoped package with exact version', () => {
    expect(reason(npx('-y', '@scope/pkg@1.2.3-beta.1'))).toBe('ok');
  });

  it('remote: carries the remote_code_unpinned caveat and ignores fingerprint order', () => {
    const f1 = `sha256:${H1}` as const;
    const f2 = `sha256:${H2}` as const;
    const a = serverIdentity({ kind: 'remote', url: 'https://x.test', toolFingerprints: [f1, f2] });
    const b = serverIdentity({ kind: 'remote', url: 'https://x.test/', toolFingerprints: [f2, f1] });
    expect(a).toEqual(b);
    expect(a.ok && a.caveats).toEqual(['remote_code_unpinned']);
  });
});
