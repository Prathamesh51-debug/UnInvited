import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, link, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PrivateKey, PublicKey } from '@biscuit-auth/biscuit-wasm';
import type { BiscuitModule } from './biscuit-loader.js';
import { generateRootKey } from './rootkey.js';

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

/** Publish a complete file. An exclusive publication leaves any winning writer's file intact. */
async function publishKey(path: string, text: string, replace = false): Promise<boolean> {
  const temporary = `${path}.${randomUUID()}.tmp.key`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(`${text}\n`, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    if (replace) await rename(temporary, path);
    else await link(temporary, path);
    return true;
  } catch (error) {
    if (!replace && (error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export async function loadOrCreateRootKey(
  b: BiscuitModule,
  dir: string,
): Promise<{ privateKey: PrivateKey; publicKey: PublicKey; created: boolean }> {
  const keyPath = join(dir, KEY_FILE);
  const pubPath = join(dir, PUB_FILE);
  let existing = await readText(keyPath);
  if (existing === undefined) {
    // Restrict the directory before any key file is written.
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (process.platform === 'win32') await restrictWindowsDir(dir);
    else await chmod(dir, 0o700);
    const { privateKey, publicKey } = generateRootKey(b);
    if (await publishKey(keyPath, privateKey.toString())) {
      const verificationKey = publicKey.toString();
      if (!(await publishKey(pubPath, verificationKey)) && (await readText(pubPath)) !== verificationKey) {
        await publishKey(pubPath, verificationKey, true);
      }
      return { privateKey, publicKey, created: true };
    }
    existing = await readText(keyPath);
    if (existing === undefined) throw new KeyStoreError('missing', `${KEY_FILE} not found`);
  }

  if (process.platform !== 'win32') await checkPosixModes(dir, keyPath);
  const privateKey = parsePrivate(b, existing);
  const publicKey = b.KeyPair.fromPrivateKey(privateKey).getPublicKey();
  const pubText = await readText(pubPath);
  if (pubText === undefined) {
    await publishKey(pubPath, publicKey.toString());
  } else if (parsePublic(b, pubText).toString() !== publicKey.toString()) {
    throw new KeyStoreError('corrupt', `${PUB_FILE} does not match ${KEY_FILE}`);
  }
  return { privateKey, publicKey, created: false };
}

export async function loadRootPublicKey(b: BiscuitModule, dir: string): Promise<PublicKey> {
  const text = await readText(join(dir, PUB_FILE));
  if (text === undefined) throw new KeyStoreError('missing', `${PUB_FILE} not found`);
  return parsePublic(b, text);
}
