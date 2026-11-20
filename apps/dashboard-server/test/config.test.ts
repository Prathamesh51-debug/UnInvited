import { describe, it, expect } from 'vitest';
import { ConfigError, loadServerConfig } from '../src/config.js';

describe('loadServerConfig', () => {
  it('uses loopback defaults', () => {
    const c = loadServerConfig({});
    expect(c).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
      allowedHosts: ['localhost', '127.0.0.1'],
      maxSandboxes: 50,
      sandboxTtlMs: 900000,
      hsts: false,
      clientIpHeader: undefined,
    });
    expect(c.sandboxDir).toMatch(/uninvited-sandboxes$/);
    expect(c.dashboardDist).toMatch(/dashboard[\\/]dist$/);
  });

  it('refuses a non-loopback HOST without ALLOWED_HOSTS, naming the variable', () => {
    expect(() => loadServerConfig({ HOST: '0.0.0.0' })).toThrow(ConfigError);
    expect(() => loadServerConfig({ HOST: '0.0.0.0', ALLOWED_HOSTS: ' , ' })).toThrow(/ALLOWED_HOSTS/);
  });

  it('accepts HOST=0.0.0.0 with an explicit list and keeps loopback defaults off', () => {
    const c = loadServerConfig({ HOST: '0.0.0.0', PORT: '3000', ALLOWED_HOSTS: 'App.Example.com, localhost:3000', HSTS: '1', CLIENT_IP_HEADER: 'Fly-Client-IP' });
    expect(c.allowedHosts).toEqual(['App.Example.com', 'localhost:3000']);
    expect(c.port).toBe(3000);
    expect(c.hsts).toBe(true);
    expect(c.clientIpHeader).toBe('fly-client-ip');
  });

  it('treats ::1 and 127.x as loopback', () => {
    expect(loadServerConfig({ HOST: '::1' }).host).toBe('::1');
    expect(loadServerConfig({ HOST: '127.0.0.2' }).allowedHosts).toContain('localhost');
  });

  it.each([
    [{ PORT: '70000' }, 'PORT'],
    [{ PORT: 'abc' }, 'PORT'],
    [{ MAX_SANDBOXES: '0' }, 'MAX_SANDBOXES'],
    [{ SANDBOX_TTL_MS: '-5' }, 'SANDBOX_TTL_MS'],
    [{ HSTS: 'yes' }, 'HSTS'],
    [{ ALLOWED_HOSTS: 'bad host' }, 'ALLOWED_HOSTS'],
    [{ CLIENT_IP_HEADER: 'a b' }, 'CLIENT_IP_HEADER'],
  ])('rejects %j', (env, variable) => {
    try {
      loadServerConfig(env);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).variable).toBe(variable);
    }
  });
});
