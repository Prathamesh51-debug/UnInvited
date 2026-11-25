import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (rel: string): string => readFileSync(root + rel, 'utf8');
const docs = ['README.md', 'docs/kiro-demo.md'];

describe('Kiro docs', () => {
  for (const file of docs) {
    it(`${file} has the required commands and the write/shell statement`, () => {
      const text = read(file);
      expect(text).toContain('uninvited.mjs init');
      expect(text).toContain('approve crypt');
      expect(text).toContain('invite --tools crypt__read_file --prefix /case/42/ --expires 1d');
      expect(text).toContain('UNINVITED_TOKEN');
      expect(text).toContain('write');
      expect(text).toMatch(/not shell/i);
      expect(text).toContain('by hand');
    });
  }

  it('the checklist lists the unverified Kiro items', () => {
    const text = read('docs/kiro-demo.md');
    expect(text).toContain('Checklist');
    expect(text).toContain('mail__send_export');
    expect(text).toContain('Not who you invited');
    expect(text).toContain('tool_name');
    expect(text).toContain('${VAR}');
    expect(text).toContain('power-uninvited');
    expect(text).toContain('stderr');
  });

  it('README documents the remote upstream, HTTP, rule, and revoke features with their limits', () => {
    const text = read('README.md');
    for (const s of ['serve --http', 'revoke', '--arg-suffix', '--window', '--max-calls', '--once', 'env:NAME', 'uninvited__events', 'revocationDir', 'usageDir']) {
      expect(text).toContain(s);
    }
    expect(text).toMatch(/405/);
    expect(text).toMatch(/homoglyph/);
    expect(text).toMatch(/private, link-local/);
  });

  it('steering files record the new import paths and invariants', () => {
    expect(read('.kiro/steering/tech.md')).toContain('StreamableHTTPClientTransport');
    expect(read('.kiro/steering/security-invariants.md')).toContain('UpstreamPolicy');
    expect(read('.kiro/steering/product.md')).toContain('Revocation_Store');
  });

  it('contains no private key marker or absolute user path', () => {
    for (const file of docs) {
      const text = read(file);
      expect(text).not.toContain('ed25519-private/');
      expect(text).not.toContain('C:\\Users');
    }
  });
});
