// Pure decision logic for the UnInvited write guard (Node built-ins only; none needed here).
// It never resolves `..` or `.`: the authority's normalizeResource must see them unchanged.

/** @param {string} p @param {boolean} win */
function isAbsolute(p, win) {
  return p.startsWith('/') || (win && /^[A-Za-z]:\//.test(p));
}

/**
 * Convert a raw write path into a workspace-relative resource ("/" + relative POSIX path).
 * @param {string} rawPath
 * @param {string} cwd
 * @param {'win32' | 'posix'} platform
 */
export function toResource(rawPath, cwd, platform) {
  const win = platform === 'win32';
  const norm = (/** @type {string} */ s) => (win ? s.replaceAll('\\', '/') : s);
  const path = norm(rawPath);
  let root = norm(cwd);
  while (root.length > 1 && root.endsWith('/')) root = root.slice(0, -1);

  if (!isAbsolute(path, win)) {
    return { ok: true, resource: '/' + path };
  }
  const fold = (/** @type {string} */ s) => (win ? s.toLowerCase() : s);
  const prefix = root.endsWith('/') ? root : root + '/';
  if (fold(path).startsWith(fold(prefix))) {
    return { ok: true, resource: path.slice(prefix.length - 1) };
  }
  return { ok: false, reason: 'outside_workspace' };
}

/** @param {unknown} input */
export function extractPath(input) {
  if (typeof input !== 'object' || input === null) return undefined;
  const rec = /** @type {Record<string, unknown>} */ (input);
  for (const key of ['path', 'file_path', 'filePath']) {
    const v = rec[key];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

/**
 * @param {{ tool_name?: unknown, tool_input?: unknown, cwd?: unknown }} event
 * @param {string | undefined} token
 * @param {(resource: string) => { code: number, stdout: string }} runCheck
 * @param {'win32' | 'posix'} [platform]
 */
export function decide(event, token, runCheck, platform = process.platform === 'win32' ? 'win32' : 'posix') {
  const path = extractPath(event?.tool_input);
  if (path === undefined) return { allow: false, reason: 'no_path' };
  if (typeof event.cwd !== 'string' || event.cwd === '') return { allow: false, reason: 'no_cwd' };
  const res = toResource(path, event.cwd, platform);
  if (!res.ok) return { allow: false, reason: res.reason };
  if (typeof token !== 'string' || token === '') return { allow: false, reason: 'no_token' };
  let outcome;
  try {
    outcome = runCheck(res.resource);
  } catch {
    return { allow: false, reason: 'check_failed' };
  }
  if (outcome === null || typeof outcome !== 'object') return { allow: false, reason: 'check_failed' };
  if (outcome.code === 0 && typeof outcome.stdout === 'string' && outcome.stdout.startsWith('ALLOW')) {
    return { allow: true };
  }
  return { allow: false, reason: outcome.code === 1 ? 'denied' : 'check_failed' };
}
