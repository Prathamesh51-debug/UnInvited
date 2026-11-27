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

/** Same list as PROTECTED_PREFIXES in packages/gateway/src/task-scope.ts (a test checks equality). */
export const PROTECTED = ['/.kiro/settings/', '/.git/', '/.uninvited/'];

/** @param {string} s */
function protectedForm(s) {
  const lower = s.toLowerCase();
  return PROTECTED.some((p) => lower.startsWith(p) || lower === p.slice(0, -1));
}

/**
 * True when the resource equals or lies under a protected directory. Also tests a
 * lexically cleaned form (backslashes, `.`/`..`, up to two percent-decodings) so a
 * disguised path is still blocked. Over-blocking is the safe direction here.
 * @param {string} resource
 */
export function isProtected(resource) {
  /** @type {string[]} */
  const forms = [resource];
  let cur = resource;
  for (let i = 0; i < 3; i++) {
    const flat = cur.replaceAll('\\', '/');
    const out = [];
    for (const seg of flat.split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') out.pop();
      else out.push(seg);
    }
    forms.push('/' + out.join('/'));
    forms.push(flat);
    let next;
    try {
      next = decodeURIComponent(cur);
    } catch {
      break;
    }
    if (next === cur) break;
    cur = next;
  }
  return forms.some(protectedForm);
}

const SHELL_NOTE = 'This hook guards the write tool only, not shell.';
const WIDEN =
  'To widen: name the path in the task text (an item under _Files:_ or in backticks) and restart the task, ' +
  'review it with `uninvited task-scope <tasks.md> <taskId>`, or run ' +
  '`node packages/gateway/bin/uninvited.mjs task-start <tasks.md> <taskId> --workspace-wide`.';

/**
 * Full stderr text for a blocked write. Never contains token text.
 * @param {string} reason
 * @param {boolean} [taskToken] true when a task token was in use
 */
export function blockMessage(reason, taskToken = false) {
  const widen = reason === 'task_scope_empty' || (taskToken && reason === 'denied') ? ` ${WIDEN}` : '';
  return `UnInvited blocked write: ${reason}.${widen} ${SHELL_NOTE}`;
}

/**
 * @param {{ tool_name?: unknown, tool_input?: unknown, cwd?: unknown }} event
 * @param {string | undefined} token
 * @param {(resource: string) => { code: number, stdout: string }} runCheck
 * @param {'win32' | 'posix'} [platform]
 * @param {{ status?: unknown } | undefined} [state] undefined: no task state file (no task hooks)
 */
export function decide(event, token, runCheck, platform = process.platform === 'win32' ? 'win32' : 'posix', state = undefined) {
  const path = extractPath(event?.tool_input);
  if (path === undefined) return { allow: false, reason: 'no_path' };
  if (typeof event.cwd !== 'string' || event.cwd === '') return { allow: false, reason: 'no_cwd' };
  const res = toResource(path, event.cwd, platform);
  if (!res.ok) return { allow: false, reason: res.reason };
  if (isProtected(res.resource)) return { allow: false, reason: 'protected_path' };
  if (state !== undefined) {
    const status = typeof state === 'object' && state !== null ? state.status : undefined;
    if (status !== 'active' && status !== 'ended') return { allow: false, reason: 'task_scope_empty' };
  }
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
