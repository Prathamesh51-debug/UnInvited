import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatFinding, scanLine, scanPath } from '../../../scripts/secret-scan-lib.mjs';
import type { Allowlist } from '../../../scripts/secret-scan-lib.mjs';

const NONE: Allowlist = { paths: [], strings: [] };
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-+/='.split('');
const tokenChars = fc.constantFrom(...TOKEN_ALPHABET);
const hex = fc.stringMatching(/^[0-9a-f]{8,64}$/);
const breaker = fc.constantFrom(' ', '"', '.', ':', ',', '(', ')');
const safeSegment = fc.stringMatching(/^[a-z0-9_-]{1,8}$/);

describe('secret scanner properties', () => {
  // Feature: hardening, Property 1: Marker detection
  it('Property 1: Marker detection', () => {
    const marker = fc.oneof(
      fc.constant('-----BEGIN'),
      hex.map((h) => `ed25519-private/${h}`),
    );
    fc.assert(
      fc.property(fc.string(), marker, fc.string(), (prefix, m, suffix) => {
        const findings = scanLine(`${prefix}${m}${suffix}`, 'src/file.ts', 1, NONE);
        expect(findings.length).toBeGreaterThanOrEqual(1);
      }),
    );
  });

  // Feature: hardening, Property 2: Long token detection
  it('Property 2: Long token detection', () => {
    fc.assert(
      fc.property(
        fc.array(tokenChars, { minLength: 120, maxLength: 300 }).map((a) => a.join('')),
        breaker,
        breaker,
        (token, before, after) => {
          const rules = scanLine(`${before}${token}${after}`, 'src/file.ts', 1, NONE).map((f) => f.rule);
          expect(rules).toContain('long-token');
        },
      ),
    );
    fc.assert(
      fc.property(
        fc.array(tokenChars, { minLength: 1, maxLength: 119 }).map((a) => a.join('')),
        breaker,
        breaker,
        (token, before, after) => {
          const rules = scanLine(`${before}${token}${after}`, 'src/file.ts', 1, NONE).map((f) => f.rule);
          expect(rules).not.toContain('long-token');
        },
      ),
    );
  });

  // Feature: hardening, Property 3: Allowlist soundness
  it('Property 3: Allowlist soundness', () => {
    const pathAllow: Allowlist = { paths: ['fixtures/**', 'docs/*.md'], strings: [] };
    fc.assert(
      fc.property(
        fc.array(safeSegment, { minLength: 0, maxLength: 3 }),
        safeSegment,
        fc.string(),
        hex,
        (dirs, name, noise, h) => {
          const line = `${noise} -----BEGIN ed25519-private/${h}`;
          for (const p of [['fixtures', ...dirs, `${name}.txt`].join('/'), `docs/${name}.md`]) {
            expect(scanLine(line, p, 1, pathAllow)).toEqual([]);
          }
        },
      ),
    );

    fc.assert(
      fc.property(
        fc.array(tokenChars, { minLength: 120, maxLength: 200 }).map((a) => a.join('')),
        safeSegment,
        (fixture, name) => {
          const allow: Allowlist = { paths: [], strings: [fixture] };
          const p = `${name}/file.ts`;
          expect(scanLine(`token = ${fixture} ;`, p, 1, allow)).toEqual([]);
          const rules = scanLine(`token = ${fixture} -----BEGIN`, p, 1, allow).map((f) => f.rule);
          expect(rules).toContain('pem-marker');
        },
      ),
    );
  });

  // Feature: hardening, Property 4: Env and key file paths
  it('Property 4: Env and key file paths', () => {
    const dir = fc.array(safeSegment, { minLength: 0, maxLength: 3 }).map((a) => a.join('/'));
    const join = (d: string, b: string) => (d === '' ? b : `${d}/${b}`);
    const flagged = fc.oneof(
      fc.constant('.env'),
      fc.stringMatching(/^[a-z0-9]{1,8}$/).filter((s) => s !== 'example').map((s) => `.env.${s}`),
      safeSegment.map((s) => `${s}.key`),
      safeSegment.map((s) => `${s}.pem`),
    );
    const clean = fc.oneof(
      fc.constantFrom('.env.example', '.envrc', 'env.ts', 'keyboard.ts', 'README.md'),
      fc.stringMatching(/^[a-z]{1,8}\.(ts|md|json|txt)$/),
    );
    fc.assert(
      fc.property(dir, flagged, (d, b) => {
        expect(scanPath(join(d, b), NONE).length).toBeGreaterThanOrEqual(1);
      }),
    );
    fc.assert(
      fc.property(dir, clean, (d, b) => {
        expect(scanPath(join(d, b), NONE)).toEqual([]);
      }),
    );
  });

  // Feature: hardening, Property 5: Output never contains the secret
  it('Property 5: Output never contains the secret', () => {
    const secret = fc.oneof(
      hex.filter((h) => h !== 'deadbeef').map((h) => ({ value: h, line: `key ed25519-private/${h}` })),
      fc
        .array(tokenChars, { minLength: 120, maxLength: 200 })
        .map((a) => a.join(''))
        .map((t) => ({ value: t, line: `token ${t}` })),
    );
    fc.assert(
      fc.property(secret, (s) => {
        const findings = scanLine(s.line, 'src/x.ts', 7, NONE);
        expect(findings.length).toBeGreaterThanOrEqual(1);
        for (const f of findings) {
          const out = formatFinding(f, 'deadbeef0123456789abcdef0123456789abcdef');
          expect(out).not.toContain(s.value);
        }
      }),
    );
  });
});
