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

  it('parses --http with optional --port and --host', () => {
    expect(parseServeArgs(['--http'])).toEqual({ config: 'uninvited.config.json', http: {} });
    expect(parseServeArgs(['--http', '--port', '0', '--host', 'localhost'])).toEqual({
      config: 'uninvited.config.json',
      http: { port: 0, host: 'localhost' },
    });
    expect(parseServeArgs(['--port', '8080', '--config', 'a.json', '--http'])).toEqual({ config: 'a.json', http: { port: 8080 } });
  });

  it('rejects invalid ports, --port/--host without --http, and repeated flags', () => {
    for (const args of [
      ['--http', '--port', 'x'],
      ['--http', '--port', '65536'],
      ['--http', '--port', '-1'],
      ['--http', '--port', '08'],
      ['--http', '--port'],
      ['--http', '--host'],
      ['--port', '80'],
      ['--host', 'h'],
      ['--http', '--http'],
      ['--config', 'a', '--config', 'b'],
    ]) {
      expect(parseServeArgs(args), args.join(' ')).toHaveProperty('error');
    }
  });

  it('rejects unknown arguments', () => {
    expect(parseServeArgs(['--nope'])).toHaveProperty('error');
    expect(parseServeArgs(['x'])).toHaveProperty('error');
  });
});
