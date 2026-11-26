import { describe, expect, it } from 'vitest';
import { connectEntries } from '../../src/console/local/connect.js';

describe('connect entries', () => {
  const e = connectEntries({ binPath: 'C:\\x\\bin\\uninvited.mjs', configPath: 'C:\\x\\uninvited.config.json' });

  it('prints the stdio entry with a token placeholder and forward slashes', () => {
    const v = JSON.parse(e.stdio!.json) as { command: string; args: string[]; env: Record<string, string> };
    expect(v.command).toBe('node');
    expect(v.args).toEqual(['C:/x/bin/uninvited.mjs', 'serve', '--config', 'C:/x/uninvited.config.json']);
    expect(v.env['UNINVITED_TOKEN']).toContain('<paste');
  });

  it('prints the http entry with url and an Authorization placeholder', () => {
    const v = JSON.parse(e.http.json) as { url: string; headers: Record<string, string> };
    expect(v.url).toBe('http://127.0.0.1:3000/mcp');
    expect(v.headers['Authorization']).toBe('Bearer <invitation>');
    expect(connectEntries({ binPath: 'b', configPath: 'c', httpUrl: 'http://127.0.0.1:9/mcp' }).http.json).toContain(':9/mcp');
  });
});
