import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PrivateKey, PublicKey } from '@biscuit-auth/biscuit-wasm';
import type { BiscuitModule } from './biscuit-loader.js';

export type KeyStoreErrorCode = 'perms' | 'acl' | 'corrupt' | 'missing';

/** Messages never contain key text. */
export class KeyStoreError extends Error {
  readonly code: KeyStoreErrorCode;
  constructor(code: KeyStoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'KeyStoreError';
    this.code = code;
  }
}

const KEY_FILE = 'root.key';
const PUB_FILE = 'root.pub';
const ED_PREFIX = 'ed25519/';

export function defaultKeyDir(): string {
  return join(homedir(), '.uninvited');
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function restrictWindowsDir(dir: string): Promise<void> {
  try {
    const user = (await run('whoami', [])).trim();
    if (user === '') throw new Error('empty user');
    await run('icacls', [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`]);
  } catch (cause) {
    throw new KeyStoreError('acl', 'could not restrict the key directory to the current user', { cause });
  }
}

async function checkPosixModes(dir: string, file: string): Promise<void> {
  const [d, f] = await Promise.all([stat(dir), stat(file)]);
  if ((d.mode & 0o077) !== 0 || (f.mode & 0o077) !== 0) {
    throw new KeyStoreError('perms', 'key directory or key file permissions are too open');
  }
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new KeyStoreError('corrupt', `cannot read ${path}`, { cause: error });
  }
}

function parsePublic(b: BiscuitModule, text: string): PublicKey {
  try {
    const hex = text.startsWith(ED_PREFIX) ? text.slice(ED_PREFIX.length) : text;
    return b.PublicKey.fromString(hex, b.SignatureAlgorithm.Ed25519);
  } catch (cause) {
    throw new KeyStoreError('corrupt', `${PUB_FILE} is not a valid public key`, { cause: undefined });
  }
}

function parsePrivate(b: BiscuitModule, text: string): PrivateKey {
  try {
    return b.PrivateKey.fromString(text);
  } catch {
    throw new KeyStoreError('corrupt', `${KEY_FILE} is not a valid private key`);
  }
}

export async function loadOrCreateRootKey(
  b: BiscuitModule,
  dir: string,
): Promise<{ privateKey: PrivateKey; publicKey: PublicKey; created: boolean }> {
  const keyPath = join(dir, KEY_FILE);
  const pubPath = join(dir, PUB_FILE);
  const existing = await readText(keyPath);

  if (existing !== undefined) {
    if (process.platform !== 'win32') await checkPosixModes(dir, keyPath);
    const privateKey = parsePrivate(b, existing);
    const publicKey = b.KeyPair.fromPrivateKey(privateKey).getPublicKey();
    const pubText = await readText(pubPath);
    if (pubText === undefined) {
      await writeFile(pubPath, `${publicKey.toString()}\n`, { mode: 0o600 });
    } else if (parsePublic(b, pubText).toString() !== publicKey.toString()) {
      throw new KeyStoreError('corrupt', `${PUB_FILE} does not match ${KEY_FILE}`);
    }
    return { privateKey, publicKey, created: false };
  }

  // Create: restrict the directory before any key file is written.
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    await restrictWindowsDir(dir);
  } else {
    await chmod(dir, 0o700);
  }
  const pair = new b.KeyPair(b.SignatureAlgorithm.Ed25519);
  const privateKey = pair.getPrivateKey();
  const publicKey = pair.getPublicKey();
  await writeFile(keyPath, `${privateKey.toString()}\n`, { flag: 'wx', mode: 0o600 });
  await writeFile(pubPath, `${publicKey.toString()}\n`, { mode: 0o600 });
  return { privateKey, publicKey, created: true };
}

export async function loadRootPublicKey(b: BiscuitModule, dir: string): Promise<PublicKey> {
  const text = await readText(join(dir, PUB_FILE));
  if (text === undefined) throw new KeyStoreError('missing', `${PUB_FILE} not found`);
  return parsePublic(b, text);
}
