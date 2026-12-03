import { describe, expect, it } from 'vitest';
import { detectSecrets, SECRET_LIMITS } from '../src/secret-scan.js';

describe('detectSecrets examples', () => {
  it('detects the AWS documentation example key', () => {
    expect(detectSecrets({ body: 'key=AKIAIOSFODNN7EXAMPLE end' }).findings).toEqual([
      { rule: 'aws_access_key_id', arg: 'body' },
    ]);
  });

  it('returns nothing for plain arguments and non-objects', () => {
    expect(detectSecrets({ path: '/case/42/notes.md' }).findings).toEqual([]);
    expect(detectSecrets(undefined).findings).toEqual([]);
    expect(detectSecrets(42).findings).toEqual([]);
  });

  it('uses the fallback name for an unsafe argument name', () => {
    expect(detectSecrets({ 'bad name!': 'AKIAIOSFODNN7EXAMPLE' }).findings).toEqual([
      { rule: 'aws_access_key_id', arg: '(argument)' },
    ]);
  });

  it('skips a throwing getter and still reports other arguments', () => {
    const args: Record<string, unknown> = { a: 'AKIAIOSFODNN7EXAMPLE' };
    Object.defineProperty(args, 'b', {
      enumerable: true,
      get() {
        throw new Error('hostile');
      },
    });
    expect(detectSecrets(args).findings).toEqual([{ rule: 'aws_access_key_id', arg: 'a' }]);
  });

  it('terminates on a cyclic structure', () => {
    const inner: Record<string, unknown> = { s: 'AKIAIOSFODNN7EXAMPLE' };
    inner['loop'] = inner;
    const args: Record<string, unknown> = { a: inner };
    args['self'] = args;
    expect(detectSecrets(args).findings).toEqual([{ rule: 'aws_access_key_id', arg: 'a' }]);
  });
});

describe('detectSecrets truncation', () => {
  it('reports truncated for oversized, too many, and too deep arguments', () => {
    expect(detectSecrets({ a: 'x'.repeat(SECRET_LIMITS.chars + 1) }).truncated).toBe(true);
    expect(detectSecrets({ a: new Array(SECRET_LIMITS.nodes + 5).fill('x') }).truncated).toBe(true);
    let deep: unknown = 'x';
    for (let i = 0; i < SECRET_LIMITS.depth + 2; i += 1) deep = { n: deep };
    expect(detectSecrets({ a: deep }).truncated).toBe(true);
  });

  it('does not report truncated for small arguments', () => {
    expect(detectSecrets({ a: 'hello', b: { c: [1, 2] } }).truncated).toBe(false);
  });
});
