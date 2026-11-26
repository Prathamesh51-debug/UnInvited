import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CryptoError,
  deriveSubkeys,
  hashWorkspaceKey,
  newWorkspaceKey,
  open,
  parseWorkspaceKey,
  seal,
  verifyWorkspaceKey,
} from '../../src/hosted/crypto.js';

const master = (): string => randomBytes(32).toString('base64');
const ctx = { purpose: 'rootkey', workspaceId: 'ws-a' };

describe('deriveSubkeys', () => {
  it('derives distinct 32-byte subkeys deterministically', () => {
    const m = master();
    const a = deriveSubkeys(m);
    const b = deriveSubkeys(m);
    expect(a.enc.length).toBe(32);
    expect(a.enc.equals(a.mac)).toBe(false);
    expect(a.enc.equals(b.enc)).toBe(true);
  });

  it.each([undefined, '', 'short', randomBytes(31).toString('base64'), randomBytes(33).toString('base64'), '!'.repeat(44)])(
    'refuses bad master key %#',
    (bad) => {
      const run = (): unknown => deriveSubkeys(bad);
      expect(run).toThrow(CryptoError);
      expect(run).toThrow(/UNINVITED_MASTER_KEY/);
      if (typeof bad === 'string' && bad.length > 3) {
        try {
          run();
        } catch (e) {
          expect((e as Error).message).not.toContain(bad);
        }
      }
    },
  );
});

describe('seal and open', () => {
  const keys = deriveSubkeys(master());

  it('round-trips and uses a fresh nonce each time', () => {
    const a = seal(keys, ctx, 'secret value');
    const b = seal(keys, ctx, 'secret value');
    expect(a).not.toBe(b);
    expect(a.split('.')).toHaveLength(4);
    expect(a.startsWith('v1.')).toBe(true);
    expect(open(keys, ctx, a)).toBe('secret value');
    expect(open(keys, ctx, seal(keys, ctx, ''))).toBe('');
  });

  it('fails when moved to another workspace, purpose, or label', () => {
    const env = seal(keys, { ...ctx, label: 'x' }, 'p');
    expect(() => open(keys, { ...ctx, workspaceId: 'ws-b', label: 'x' }, env)).toThrow(CryptoError);
    expect(() => open(keys, { ...ctx, purpose: 'hdr', label: 'x' }, env)).toThrow(CryptoError);
    expect(() => open(keys, { ...ctx, label: 'y' }, env)).toThrow(CryptoError);
  });

  it('fails under a different master key and on tampering, with a message free of material', () => {
    const env = seal(keys, ctx, 'PLAINTEXTMARK');
    const other = deriveSubkeys(master());
    expect(() => open(other, ctx, env)).toThrow(/cannot open sealed value/);
    const parts = env.split('.');
    const ct = Buffer.from(parts[2] as string, 'base64url');
    ct[0] = (ct[0] as number) ^ 1;
    const tampered = [parts[0], parts[1], ct.toString('base64url'), parts[3]].join('.');
    let message = '';
    try {
      open(keys, ctx, tampered);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe('cannot open sealed value');
    for (const bad of ['', 'v2.a.b.c', 'v1.a.b', `${env}.x`, 'v1...']) {
      expect(() => open(keys, ctx, bad)).toThrow(CryptoError);
    }
  });

  it('rejects ambiguous contexts', () => {
    expect(() => seal(keys, { purpose: 'a|b', workspaceId: 'w' }, 'x')).toThrow(CryptoError);
    expect(() => seal(keys, { purpose: 'a', workspaceId: '' }, 'x')).toThrow(CryptoError);
  });
});

describe('workspace keys', () => {
  const keys = deriveSubkeys(master());

  it('creates keys that parse, hash, and verify', () => {
    const k = newWorkspaceKey();
    expect(k.key).toBe(`uiw1.${k.id}.${k.secret}`);
    expect(Buffer.from(k.secret, 'base64url')).toHaveLength(32);
    expect(parseWorkspaceKey(k.key)).toEqual({ id: k.id, secret: k.secret });
    const h = hashWorkspaceKey(keys, k.secret);
    expect(verifyWorkspaceKey(keys, k.secret, h)).toBe(true);
    expect(verifyWorkspaceKey(keys, newWorkspaceKey().secret, h)).toBe(false);
    expect(verifyWorkspaceKey(deriveSubkeys(master()), k.secret, h)).toBe(false);
    expect(verifyWorkspaceKey(keys, k.secret, '')).toBe(false);
    expect(h).not.toContain(k.secret);
  });

  it('rejects malformed key text', () => {
    for (const bad of ['', 'uiw1.a', 'uiw2.a.b', 'uiw1.a.b.c', 'uiw1..b', 'uiw1.a b.c']) {
      expect(parseWorkspaceKey(bad)).toBeUndefined();
    }
  });
});
