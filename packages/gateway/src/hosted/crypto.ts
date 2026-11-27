import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Hosted-mode crypto: AES-256-GCM sealing and workspace-key hashing.
 * Errors never carry key, plaintext, or ciphertext material.
 */

export const MASTER_KEY_VAR = 'UNINVITED_MASTER_KEY';

const VERSION = 'v1';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_PREFIX = 'uiw1';
const BASE64_32 = /^[A-Za-z0-9+/]{43}=$/;
const B64URL = /^[A-Za-z0-9_-]*$/;

/** Strict canonical base64url: alphabet only, no padding, exact byte length (when given), re-encodes to the input. */
function decodeB64url(text: string, bytes?: number): Buffer | undefined {
  if (!B64URL.test(text)) return undefined;
  const buf = Buffer.from(text, 'base64url');
  if (bytes !== undefined && buf.length !== bytes) return undefined;
  return buf.toString('base64url') === text ? buf : undefined;
}

export type CryptoErrorCode = 'master_key' | 'bad_context' | 'open_failed';

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;
  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}

export interface Subkeys {
  readonly enc: Buffer;
  readonly mac: Buffer;
}

/** Binds a ciphertext to what it protects. `label` may contain `|`; the other fields may not. */
export interface SealContext {
  purpose: string;
  workspaceId: string;
  label?: string;
}

/** Derives the `enc` and `mac` subkeys. The error names only the variable, never the value. */
export function deriveSubkeys(masterKeyBase64: string | undefined): Subkeys {
  const fail = (): never => {
    throw new CryptoError('master_key', `${MASTER_KEY_VAR} must be base64 of exactly 32 bytes`);
  };
  if (typeof masterKeyBase64 !== 'string' || !BASE64_32.test(masterKeyBase64)) return fail();
  const master = Buffer.from(masterKeyBase64, 'base64');
  if (master.length !== 32 || master.toString('base64') !== masterKeyBase64) return fail();
  const derive = (info: string): Buffer =>
    Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), `uninvited-hosted-v1|${info}`, 32));
  const keys = { enc: derive('enc'), mac: derive('mac') };
  master.fill(0);
  return keys;
}

function aad(ctx: SealContext): Buffer {
  const { purpose, workspaceId, label = '' } = ctx;
  if (purpose === '' || workspaceId === '' || purpose.includes('|') || workspaceId.includes('|')) {
    throw new CryptoError('bad_context', 'invalid seal context');
  }
  return Buffer.from(`${purpose}|${workspaceId}|${label}`, 'utf8');
}

/** Returns `v1.<nonce>.<ciphertext>.<tag>` (base64url), with a fresh random nonce per call. */
export function seal(keys: Subkeys, ctx: SealContext, plaintext: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keys.enc, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(ctx));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, nonce, ciphertext, tag].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

/** Opens an envelope. Any failure (format, version, context, tamper, wrong key) is the same closed error. */
export function open(keys: Subkeys, ctx: SealContext, envelope: string): string {
  const closed = (): never => {
    throw new CryptoError('open_failed', 'cannot open sealed value');
  };
  const context = aad(ctx);
  const parts = typeof envelope === 'string' ? envelope.split('.') : [];
  if (parts.length !== 4 || parts[0] !== VERSION) return closed();
  const [, n, c, t] = parts as [string, string, string, string];
  const nonce = decodeB64url(n, NONCE_BYTES);
  const ciphertext = decodeB64url(c);
  const tag = decodeB64url(t, TAG_BYTES);
  if (!nonce || !ciphertext || !tag) return closed();
  try {
    const decipher = createDecipheriv('aes-256-gcm', keys.enc, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(context);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return closed();
  }
}

/** HMAC-SHA256 of the workspace-key secret under the `mac` subkey, base64url. */
export function hashWorkspaceKey(keys: Subkeys, secret: string): string {
  return createHmac('sha256', keys.mac).update(secret, 'utf8').digest('base64url');
}

/** Constant-time check of a presented secret against a stored hash. */
export function verifyWorkspaceKey(keys: Subkeys, secret: string, storedHash: string): boolean {
  const actual = Buffer.from(hashWorkspaceKey(keys, secret), 'utf8');
  const expected = Buffer.from(typeof storedHash === 'string' ? storedHash : '', 'utf8');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export interface WorkspaceKey {
  id: string;
  secret: string;
  /** The full `uiw1.<id>.<secret>` text, shown to the user once. */
  key: string;
}

/** The id is public (it appears in the gateway URL); the secret is 32 random bytes. */
export function newWorkspaceKey(): WorkspaceKey {
  const id = randomBytes(12).toString('base64url');
  const secret = randomBytes(32).toString('base64url');
  return { id, secret, key: `${KEY_PREFIX}.${id}.${secret}` };
}

/** A fresh secret for an existing workspace id (key rotation). The id stays; only the secret changes. */
export function rotateWorkspaceKey(id: string): WorkspaceKey {
  if (!decodeB64url(id, 12)) throw new CryptoError('bad_context', 'invalid workspace id');
  const secret = randomBytes(32).toString('base64url');
  return { id, secret, key: `${KEY_PREFIX}.${id}.${secret}` };
}

/** Splits `uiw1.<id>.<secret>`; returns undefined for any other shape. */
export function parseWorkspaceKey(text: string): { id: string; secret: string } | undefined {
  if (typeof text !== 'string') return undefined;
  const parts = text.split('.');
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX) return undefined;
  const [, id, secret] = parts as [string, string, string];
  if (!decodeB64url(id, 12) || !decodeB64url(secret, 32)) return undefined;
  return { id, secret };
}
