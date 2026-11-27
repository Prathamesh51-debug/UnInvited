import type { PrivateKey, PublicKey } from '@biscuit-auth/biscuit-wasm';
import type { BiscuitModule } from './biscuit-loader.js';

export interface RootKey {
  privateKey: PrivateKey;
  publicKey: PublicKey;
}

/** Messages never contain key text. */
export class RootKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RootKeyError';
  }
}

/** Creates a new Ed25519 root key pair in memory. Touches no file. */
export function generateRootKey(b: BiscuitModule): RootKey {
  const pair = new b.KeyPair(b.SignatureAlgorithm.Ed25519);
  return { privateKey: pair.getPrivateKey(), publicKey: pair.getPublicKey() };
}

/** Parses private key text (as written by `PrivateKey.toString()`) and derives the public key. */
export function rootKeyFromText(b: BiscuitModule, text: string): RootKey {
  try {
    const privateKey = b.PrivateKey.fromString(text.trim());
    const publicKey = b.KeyPair.fromPrivateKey(privateKey).getPublicKey();
    return { privateKey, publicKey };
  } catch {
    throw new RootKeyError('not a valid private key');
  }
}
