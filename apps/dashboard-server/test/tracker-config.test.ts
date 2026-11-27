import { describe, expect, it } from 'vitest';
import { ConfigError } from '../src/config.js';
import { loadTrackerConfig } from '../src/tracker/config.js';

const list = (v: unknown): { TRACKER_SERVERS: string } => ({ TRACKER_SERVERS: JSON.stringify(v) });
const ok = { alias: 'a', url: 'https://example.com/mcp' };

describe('loadTrackerConfig', () => {
  it('is disabled and empty when unset or blank', () => {
    for (const env of [{}, { TRACKER_SERVERS: '' }, { TRACKER_SERVERS: '  ' }]) {
      expect(loadTrackerConfig(env)).toEqual({ servers: [], intervalMs: 3_600_000, enabled: false });
    }
  });

  it('treats an empty array as disabled', () => {
    expect(loadTrackerConfig(list([])).enabled).toBe(false);
  });

  it('accepts a valid entry and enables the tracker', () => {
    const c = loadTrackerConfig({ ...list([ok]), TRACKER_INTERVAL_MS: '120000' });
    expect(c).toEqual({ servers: [ok], intervalMs: 120000, enabled: true });
  });

  it.each([
    ['not json', '{nope'],
    ['not an array', '{}'],
    ['non-object entry', '[1]'],
    ['extra key', JSON.stringify([{ ...ok, headers: {} }])],
    ['bad alias', JSON.stringify([{ alias: '../x', url: ok.url }])],
    ['duplicate alias', JSON.stringify([ok, { ...ok, alias: 'A' }])],
    ['http url', JSON.stringify([{ alias: 'a', url: 'http://example.com/' }])],
    ['loopback url', JSON.stringify([{ alias: 'a', url: 'https://127.0.0.1/' }])],
    ['userinfo url', JSON.stringify([{ alias: 'a', url: 'https://u:p@example.com/' }])],
    ['null entry', '[null]'],
    ['array entry', '[[]]'],
    ['missing url key', JSON.stringify([{ alias: 'a', link: ok.url }])],
    ['non-string url', JSON.stringify([{ alias: 'a', url: 5 }])],
    ['non-string alias', JSON.stringify([{ alias: 5, url: ok.url }])],
    ['too many', JSON.stringify(Array.from({ length: 21 }, (_, i) => ({ alias: `s${i}`, url: ok.url })))],
  ])('refuses %s, naming TRACKER_SERVERS', (_n, raw) => {
    try {
      loadTrackerConfig({ TRACKER_SERVERS: raw });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).variable).toBe('TRACKER_SERVERS');
    }
  });

  it('does not echo URL userinfo in the error', () => {
    const raw = JSON.stringify([{ alias: 'a', url: 'https://user:sekret-value@example.com/' }]);
    expect(() => loadTrackerConfig({ TRACKER_SERVERS: raw })).toThrow(/entry 0/);
    try {
      loadTrackerConfig({ TRACKER_SERVERS: raw });
    } catch (e) {
      expect((e as Error).message).not.toContain('sekret-value');
    }
  });

  it.each(['60000', '86400000'])('accepts the interval boundary %s', (v) => {
    expect(loadTrackerConfig({ TRACKER_INTERVAL_MS: v }).intervalMs).toBe(Number(v));
  });

  it.each(['59999', '86400001', '0', 'abc', '1.5'])('bounds the interval: %s', (v) => {
    expect(() => loadTrackerConfig({ TRACKER_INTERVAL_MS: v })).toThrow(ConfigError);
  });
});
