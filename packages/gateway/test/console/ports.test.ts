import { describe, expect, it } from 'vitest';
import { createServers } from '../../src/console/local/servers.js';
import { createInvitationService } from '../../src/console/local/invitations.js';
import type { ConfigPort, RegistryPort } from '../../src/console/local/ports.js';
import { ConsoleError } from '../../src/console/types.js';

function memoryConfig(initial: object): ConfigPort & { text: string } {
  let tail: Promise<unknown> = Promise.resolve();
  const port = {
    text: JSON.stringify(initial),
    baseDir: process.cwd(),
    read: async () => port.text,
    write: async (t: string) => {
      port.text = t;
    },
    exclusive<T>(fn: () => Promise<T>): Promise<T> {
      const run = tail.then(fn, fn);
      tail = run.catch(() => undefined);
      return run;
    },
  };
  return port;
}

const base = { version: 1, lockfile: 'x.lock', auditLog: 'a.jsonl', servers: [{ alias: 'seed', transport: 'http', url: 'https://seed.example.com/mcp' }] };

describe('console ports', () => {
  it('servers module reads and writes config through a custom ConfigPort and still applies the policy', async () => {
    const config = memoryConfig(base);
    const mod = createServers({ configPath: 'unused.json', config });
    await expect(mod.addHttpServer({ alias: 'a', url: 'http://example.com/mcp' })).rejects.toMatchObject({ code: 'policy_denied' });
    expect(JSON.parse(config.text).servers).toHaveLength(1);
    await mod.addHttpServer({ alias: 'a', url: 'https://example.com/mcp' }).catch((e) => {
      if (!(e instanceof ConsoleError)) throw e;
    });
    expect(JSON.parse(config.text).servers).toHaveLength(2);
    await expect(mod.setResourceMapping('a', 'bad tool', 'path')).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('invitation service reports registry_unreadable when the RegistryPort throws', async () => {
    const registry: RegistryPort = {
      readRegistry: async () => {
        throw new Error('boom');
      },
      writeRegistry: async () => undefined,
      readTokens: async () => undefined,
      writeTokens: async () => undefined,
    };
    const service = createInvitationService({
      authority: undefined as never,
      key: { privateKey: async () => undefined as never, publicKey: async () => undefined as never },
      registry,
      revocationStore: undefined as never,
    });
    await expect(service.list()).rejects.toMatchObject({ code: 'registry_unreadable' });
  });
});
