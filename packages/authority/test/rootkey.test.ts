import { describe, expect, it } from 'vitest';
import { loadBiscuit } from '../src/biscuit-loader.js';
import { RootKeyError, generateRootKey, rootKeyFromText } from '../src/rootkey.js';

describe('rootkey', () => {
  it('generates distinct keys and round-trips through text', async () => {
    const b = await loadBiscuit();
    const a = generateRootKey(b);
    const other = generateRootKey(b);
    expect(a.publicKey.toString()).not.toBe(other.publicKey.toString());
    const parsed = rootKeyFromText(b, `${a.privateKey.toString()}\n`);
    expect(parsed.privateKey.toString()).toBe(a.privateKey.toString());
    expect(parsed.publicKey.toString()).toBe(a.publicKey.toString());
  });

  it('rejects bad text without echoing it', async () => {
    const b = await loadBiscuit();
    const bad = 'not-a-key-SECRETMARKER';
    let caught: unknown;
    try {
      rootKeyFromText(b, bad);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RootKeyError);
    expect(String((caught as Error).message)).not.toContain('SECRETMARKER');
  });
});
