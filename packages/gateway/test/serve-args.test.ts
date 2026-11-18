import { describe, expect, it } from 'vitest';
import { parseServeArgs } from '../src/serve.js';

describe('parseServeArgs', () => {
  it('defaults the config and leaves keyDir unset', () => {
    expect(parseServeArgs([])).toEqual({ config: 'uninvited.config.json' });
  });

  it('reads --config and --key-dir in any order', () => {
    expect(parseServeArgs(['--config', 'a.json', '--key-dir', 'k'])).toEqual({ config: 'a.json', keyDir: 'k' });
    expect(parseServeArgs(['--key-dir', 'k', '--config', 'a.json'])).toEqual({ config: 'a.json', keyDir: 'k' });
  });

  it('rejects missing values', () => {
    for (const args of [['--config'], ['--key-dir'], ['--key-dir', ''], ['--config', '--key-dir', 'k']]) {
      expect(parseServeArgs(args)).toHaveProperty('error');
    }
  });

  it('rejects unknown arguments', () => {
    expect(parseServeArgs(['--nope'])).toHaveProperty('error');
    expect(parseServeArgs(['x'])).toHaveProperty('error');
  });
});
