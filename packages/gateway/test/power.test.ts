import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../power/', import.meta.url));
const read = (rel: string): string => readFileSync(root + rel, 'utf8');
const files = ['plugin.json', 'mcp.json', 'skills/uninvited-setup/SKILL.md'];

describe('Power files', () => {
  it('plugin.json has the required fields', () => {
    const p = JSON.parse(read('plugin.json')) as Record<string, unknown>;
    expect(typeof p['$schema']).toBe('string');
    expect(p['name']).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
    expect(p['version']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(typeof p['description']).toBe('string');
    expect(typeof (p['author'] as { name?: unknown }).name).toBe('string');
    expect(Array.isArray(p['keywords'])).toBe(true);
    expect(p['license']).toBe('MIT');
  });

  it('mcp.json has one stdio server using node and ${UNINVITED_TOKEN}', () => {
    const m = JSON.parse(read('mcp.json')) as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    expect(Object.keys(m.mcpServers)).toEqual(['uninvited']);
    const s = m.mcpServers['uninvited']!;
    expect(s.command).toBe('node');
    expect(s.args).toEqual(['packages/gateway/bin/uninvited.mjs', 'serve', '--config', 'uninvited.config.json']);
    expect(s.env['UNINVITED_TOKEN']).toBe('${UNINVITED_TOKEN}');
  });

  it('SKILL.md frontmatter name equals the folder name and covers the steps', () => {
    const text = read('skills/uninvited-setup/SKILL.md');
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    expect(fm).not.toBeNull();
    expect(fm![1]).toMatch(/^name: uninvited-setup$/m);
    expect(fm![1]).toMatch(/^description: .+/m);
    for (const word of ['pnpm', 'approve', 'invite', 'Restart']) expect(text).toContain(word);
    expect(text).toContain('write');
    expect(text).toMatch(/not `?shell`?/);
    expect(text).toContain('by hand');
  });

  it('contains no token, private key, or absolute user path', () => {
    for (const f of files) {
      const text = read(f);
      expect(text).not.toContain('ed25519-private/');
      expect(text).not.toContain('C:\\Users');
      expect(text).not.toMatch(/\bEn[A-Za-z0-9_-]{40,}/);
    }
  });
});
