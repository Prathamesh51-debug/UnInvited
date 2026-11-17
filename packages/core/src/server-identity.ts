import { createHash } from 'node:crypto';
import { canonicalize } from './canonicalize.js';
import type { Fingerprint } from './fingerprint.js';

/** A file's relative path ('/' separators) and the SHA-256 (64 lowercase hex) of its raw bytes. */
export interface FileDigest {
  path: string;
  sha256: string;
}

export type ServerSpec =
  | { kind: 'local'; command: string; args: readonly string[]; files: readonly FileDigest[] }
  | { kind: 'npx'; command: string; args: readonly string[] }
  | { kind: 'remote'; url: string; toolFingerprints: readonly Fingerprint[] };

export type IdentityReason =
  | 'npx_package_missing'
  | 'npx_unsupported_flag'
  | 'npx_version_missing'
  | 'npx_version_latest'
  | 'npx_version_range'
  | 'npx_version_not_exact'
  | 'local_files_empty'
  | 'file_path_invalid'
  | 'file_path_duplicate'
  | 'file_digest_invalid'
  | 'remote_url_invalid';

export type ServerIdentityResult =
  | { ok: true; id: `sha256:${string}`; caveats: readonly string[] }
  | { ok: false; reason: IdentityReason; detail: string };

const SHA256_HEX = /^[0-9a-f]{64}$/;
const EXACT_SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;
const UNSUPPORTED_NPX_FLAGS = ['-p', '--package', '-c', '--call'];

function fail(reason: IdentityReason, detail: string): ServerIdentityResult {
  return { ok: false, reason, detail };
}

function hashRecord(record: Parameters<typeof canonicalize>[0], caveats: readonly string[]): ServerIdentityResult {
  const digest = createHash('sha256').update(canonicalize(record), 'utf8').digest('hex');
  return { ok: true, id: `sha256:${digest}`, caveats };
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validPath(path: string): boolean {
  if (path.length === 0 || path.includes('\\') || path.startsWith('/')) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

function localIdentity(spec: Extract<ServerSpec, { kind: 'local' }>): ServerIdentityResult {
  if (spec.files.length === 0) return fail('local_files_empty', 'a local server needs at least one file digest');
  const seen = new Set<string>();
  for (const f of spec.files) {
    if (typeof f.path !== 'string' || !validPath(f.path)) {
      return fail('file_path_invalid', `invalid file path: ${JSON.stringify(f.path)}`);
    }
    if (seen.has(f.path)) return fail('file_path_duplicate', `duplicate file path: ${f.path}`);
    seen.add(f.path);
    if (typeof f.sha256 !== 'string' || !SHA256_HEX.test(f.sha256)) {
      return fail('file_digest_invalid', `invalid sha256 for ${f.path}`);
    }
  }
  const files = [...spec.files]
    .sort((a, b) => compareCodeUnits(a.path, b.path))
    .map((f) => ({ path: f.path, sha256: f.sha256 }));
  return hashRecord({ v: 1, kind: 'local', command: spec.command, args: [...spec.args], files }, []);
}

function classifyVersion(version: string): IdentityReason | null {
  if (version === 'latest') return 'npx_version_latest';
  const core = version.split('-')[0] ?? '';
  if (
    /[\^~*><=|\s]/.test(version) ||
    core.split('.').some((s) => s === 'x' || s === 'X') ||
    /^\d+(\.\d+)?$/.test(version)
  ) {
    return 'npx_version_range';
  }
  return EXACT_SEMVER.test(version) ? null : 'npx_version_not_exact';
}

function npxIdentity(spec: Extract<ServerSpec, { kind: 'npx' }>): ServerIdentityResult {
  const base = spec.command.split(/[\\/]/).pop() ?? '';
  if (base !== 'npx' && base !== 'npx.cmd') return fail('npx_package_missing', `command is not npx: ${spec.command}`);
  let pkgArg: string | undefined;
  for (const arg of spec.args) {
    if (!arg.startsWith('-')) {
      pkgArg = arg;
      break;
    }
    if (UNSUPPORTED_NPX_FLAGS.some((f) => arg === f || arg.startsWith(`${f}=`))) {
      return fail('npx_unsupported_flag', `unsupported npx flag: ${arg}`);
    }
  }
  if (pkgArg === undefined) return fail('npx_package_missing', 'no package argument');
  const at = pkgArg.lastIndexOf('@');
  if (at <= 0) return fail('npx_version_missing', `no @version in ${pkgArg}`);
  const pkg = pkgArg.slice(0, at);
  const version = pkgArg.slice(at + 1);
  if (version === '') return fail('npx_version_missing', `empty version in ${pkgArg}`);
  const bad = classifyVersion(version);
  if (bad !== null) return fail(bad, `version is not exact semver: ${version}`);
  return hashRecord({ v: 1, kind: 'npx', package: pkg, version, args: [...spec.args] }, []);
}

function remoteIdentity(spec: Extract<ServerSpec, { kind: 'remote' }>): ServerIdentityResult {
  let url: URL;
  try {
    url = new URL(spec.url);
  } catch {
    return fail('remote_url_invalid', 'url does not parse');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail('remote_url_invalid', `unsupported protocol: ${url.protocol}`);
  }
  const toolFingerprints = [...spec.toolFingerprints].sort(compareCodeUnits);
  return hashRecord({ v: 1, kind: 'remote', url: url.href, toolFingerprints }, ['remote_code_unpinned']);
}

/** Computes a stable identity for a server, or a reason code when it cannot be pinned. */
export function serverIdentity(spec: ServerSpec): ServerIdentityResult {
  switch (spec.kind) {
    case 'local':
      return localIdentity(spec);
    case 'npx':
      return npxIdentity(spec);
    case 'remote':
      return remoteIdentity(spec);
    default:
      return fail('remote_url_invalid', 'unknown server kind');
  }
}
