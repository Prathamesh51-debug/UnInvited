import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { mcpEntry, runInit, starterConfigText } from '../src/init.js';

const binPath = '/opt/uninvited/bin/uninvited.mjs';

describe('init properties', () => {
  // Feature: kiro-integration, Property 4: init never overwrites without --force
  // **Validates: Requirements 6.2, 6.3**
  it('Property 4: init never overwrites without --force', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-init-p4-'));
    try {
      const cfg = path.join(dir, 'c.json');
      await fc.assert(
        fc.asyncProperty(fc.string({ maxLength: 200 }), async (content) => {
          await writeFile(cfg, content);
          const io = { stdout: () => {}, stderr: () => {} };
          const code = await runInit(['--config', cfg], io, { cwd: dir, binPath });
          expect(code).toBe(2);
          expect(await readFile(cfg, 'utf8')).toBe(content);
          const forced = await runInit(['--config', cfg, '--force'], io, { cwd: dir, binPath });
          expect(forced).toBe(0);
          expect(await readFile(cfg, 'utf8')).toBe(starterConfigText());
        }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Feature: kiro-integration, Property 5: Starter output is valid and secret-free
  // **Validates: Requirements 6.1, 6.4, 6.5, 6.6, 6.8**
  it('Property 5: starter output is valid and secret-free', () => {
    const seg = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);
    const p = fc.array(seg, { minLength: 1, maxLength: 4 }).map((s) => '/' + s.join('/'));
    fc.assert(
      fc.property(p, p, (configPath, bin) => {
        const text = starterConfigText();
        expect(() => parseConfig(text, '/base')).not.toThrow();
        const entryText = mcpEntry({ binPath: bin, configPath });
        const entry = JSON.parse(entryText) as { mcpServers: Record<string, { args: string[] }> };
        expect(Object.keys(entry.mcpServers)).toEqual(['uninvited']);
        const args = entry.mcpServers['uninvited']!.args;
        expect(args.slice(-2)).toEqual(['--config', configPath]);
        for (const out of [text, entryText]) {
          expect(out).not.toContain('ed25519-private/');
          expect(out).not.toMatch(/\.kiro[\\/]settings/);
          expect(out).not.toMatch(/\bEo[A-Za-z0-9_-]{40,}/);
        }
      }),
    );
  });
});
