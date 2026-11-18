import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const rootConfig = fileURLToPath(new URL('../../../uninvited.config.json', import.meta.url));

describe('root uninvited.config.json', () => {
  it('is accepted by loadConfig with the crypt and mail aliases', async () => {
    const config = await loadConfig(rootConfig);
    expect(config.servers.map((s) => s.alias)).toEqual(['crypt', 'mail']);
    for (const s of config.servers) {
      expect(s.transport).toBe('stdio');
      expect('identityDir' in s && s.identityDir).toBeTruthy();
    }
  });
});
