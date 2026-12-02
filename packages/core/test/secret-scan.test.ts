import { describe, expect, it } from 'vitest';
import { detectSecrets } from '../src/secret-scan.js';

describe('detectSecrets examples', () => {
  it('detects the AWS documentation example key', () => {
    expect(detectSecrets({ body: 'key=AKIAIOSFODNN7EXAMPLE end' })).toEqual([
      { rule: 'aws_access_key_id', arg: 'body' },
    ]);
  });

  it('returns nothing for plain arguments and non-objects', () => {
    expect(detectSecrets({ path: '/case/42/notes.md' })).toEqual([]);
    expect(detectSecrets(undefined)).toEqual([]);
    expect(detectSecrets(42)).toEqual([]);
  });

  it('uses the fallback name for an unsafe argument name', () => {
    expect(detectSecrets({ 'bad name!': 'AKIAIOSFODNN7EXAMPLE' })).toEqual([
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
    expect(detectSecrets(args)).toEqual([{ rule: 'aws_access_key_id', arg: 'a' }]);
  });

  it('terminates on a cyclic structure', () => {
    const inner: Record<string, unknown> = { s: 'AKIAIOSFODNN7EXAMPLE' };
    inner['loop'] = inner;
    const args: Record<string, unknown> = { a: inner };
    args['self'] = args;
    expect(detectSecrets(args)).toEqual([{ rule: 'aws_access_key_id', arg: 'a' }]);
  });
});
