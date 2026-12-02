import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { detectSecrets, SECRET_LIMITS } from '../src/secret-scan.js';
import type { SecretRule } from '../src/secret-scan.js';

const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
const UPPER_DIGIT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
const ARG_NAMES = ['query', 'body', 'path', 'content', 'text'] as const;
const RULES: readonly SecretRule[] = [
  'pem_private_key',
  'aws_access_key_id',
  'github_token',
  'sk_key',
  'slack_token',
  'env_block',
];

const chars = (alphabet: string[], min: number, max: number): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...alphabet), { minLength: min, maxLength: max }).map((a) => a.join(''));

// Padding made of non-word, non-newline characters, so word boundaries around a secret hold.
const pad = fc
  .array(fc.constantFrom(' ', '.', ',', ':', ';', '!'), { maxLength: 6 })
  .map((a) => a.join(''));

interface Sample {
  rule: SecretRule;
  secret: string;
  /** Text placed around the secret (env blocks need their own lines). */
  wrap: (secret: string, before: string, after: string) => string;
}

const inline = (secret: string, before: string, after: string): string => `${before}${secret}${after}`;

const samples: fc.Arbitrary<Sample> = fc.oneof(
  fc
    .tuple(fc.constantFrom('', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED '))
    .map(([label]) => ({
      rule: 'pem_private_key' as const,
      secret: `-----BEGIN ${label}PRIVATE KEY-----`,
      wrap: inline,
    })),
  fc.tuple(fc.constantFrom('AKIA', 'ASIA'), chars(UPPER_DIGIT, 16, 16)).map(([p, s]) => ({
    rule: 'aws_access_key_id' as const,
    secret: `${p}${s}`,
    wrap: inline,
  })),
  fc.tuple(fc.constantFrom('ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'), chars(ALNUM, 20, 40)).map(([p, s]) => ({
    rule: 'github_token' as const,
    secret: `${p}${s}`,
    wrap: inline,
  })),
  fc.tuple(fc.constantFrom('sk-', 'sk-ant-'), chars(ALNUM, 20, 50)).map(([p, s]) => ({
    rule: 'sk_key' as const,
    secret: `${p}${s}`,
    wrap: inline,
  })),
  fc.tuple(fc.constantFrom('xoxb-', 'xoxp-', 'xoxa-'), chars(ALNUM, 10, 40)).map(([p, s]) => ({
    rule: 'slack_token' as const,
    secret: `${p}${s}`,
    wrap: inline,
  })),
  fc
    .array(fc.tuple(chars(UPPER_DIGIT, 1, 1), chars(UPPER_DIGIT, 1, 20), chars(ALNUM, 1, 20)), {
      minLength: 3,
      maxLength: 6,
    })
    .map((rows) => ({
      rule: 'env_block' as const,
      secret: rows.map(([a, b, v]) => `${a.replace(/[0-9]/, 'K')}${b}=${v}`).join('\n'),
      wrap: (secret: string, before: string, after: string) => `${before}\n${secret}\n${after}`,
    })),
);

// 0 to 7 container wrappers keep the secret string within depth 8 of the argument map.
const wrapper = fc.constantFrom('object', 'array');

function nest(value: unknown, kinds: string[]): unknown {
  let out = value;
  for (const kind of kinds) out = kind === 'array' ? ['x', out, 1] : { filler: 1, inner: out };
  return out;
}

// Rule names legitimately appear in a finding, and some contain words that also occur in secrets
// (for example "github"). The check looks at everything else the finding carries.
function leaked(findings: unknown[], secret: string): boolean {
  const text = JSON.stringify(findings.map((f) => ({ ...(f as object), rule: '' })));
  for (let i = 0; i + 6 <= secret.length; i += 1) {
    if (text.includes(secret.slice(i, i + 6))) return true;
  }
  return false;
}

describe('secret detector properties', () => {
  // Feature: response-guards, Property 6: Secret detection finds each class and reveals no value
  it('Property 6: Secret detection finds each class and reveals no value', () => {
    fc.assert(
      fc.property(
        samples,
        pad,
        pad,
        fc.array(wrapper, { maxLength: 7 }),
        fc.constantFrom(...ARG_NAMES),
        (sample, before, after, kinds, arg) => {
          const text = sample.wrap(sample.secret, before, after);
          const findings = detectSecrets({ other: 'plain', [arg]: nest(text, kinds) });
          expect(findings).toContainEqual({ rule: sample.rule, arg });
          expect(findings.every((f) => Object.keys(f).sort().join() === 'arg,rule')).toBe(true);
          expect(findings.every((f) => RULES.includes(f.rule))).toBe(true);
          expect(leaked(findings, sample.secret)).toBe(false);
        },
      ),
    );
  });

  // Feature: response-guards, Property 7: Secret detector is total, bounded, and deterministic
  it('Property 7: Secret detector is total, bounded, and deterministic', () => {
    const hostile = (v: unknown): unknown => {
      const obj: Record<string, unknown> = { a: v };
      Object.defineProperty(obj, 'bad', {
        enumerable: true,
        get() {
          throw new Error('boom');
        },
      });
      obj['self'] = obj;
      return obj;
    };
    fc.assert(
      fc.property(fc.anything(), fc.boolean(), (v, wrap) => {
        const input = wrap ? hostile(v) : v;
        const first = detectSecrets(input);
        const second = detectSecrets(input);
        expect(second).toEqual(first);
        expect(Array.isArray(first)).toBe(true);
      }),
    );
  });

  // Feature: response-guards, Property 7: Secret detector is total, bounded, and deterministic
  it('Property 7: a secret beyond the depth, node, or character limit is not found', () => {
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    fc.assert(
      fc.property(
        fc.constantFrom('depth', 'nodes', 'chars'),
        fc.integer({ min: 0, max: 50 }),
        (kind, extra) => {
          let args: unknown;
          if (kind === 'depth') {
            args = { a: nest(secret, Array<string>(SECRET_LIMITS.depth + extra).fill('object')) };
          } else if (kind === 'nodes') {
            args = { a: new Array(SECRET_LIMITS.nodes + 100 + extra).fill(0), b: secret };
          } else {
            args = { a: `${'x'.repeat(SECRET_LIMITS.chars + extra)} ${secret}`, b: secret };
          }
          expect(detectSecrets(args).filter((f) => f.arg === 'b' || kind !== 'chars')).toEqual([]);
          expect(detectSecrets(args)).toEqual([]);
        },
      ),
    );
  });
});
