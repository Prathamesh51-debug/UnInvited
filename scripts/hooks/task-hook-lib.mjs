// Task locator for the UnInvited task hooks (Node built-ins only).
// The PreTaskExec/PostTaskExec stdin fields are unverified, so every field is optional and
// unknown fields are ignored. No result (undefined) means "fail closed": the caller writes
// state `unlocated`. This module never reads or prints a token.
import { basename, isAbsolute, relative, resolve } from 'node:path';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const TASKS_FILE_FIELDS = ['tasks_file', 'tasksFile', 'tasks_path', 'tasksPath'];

/** @param {unknown} v */
function str(v) {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/** @param {unknown} v @returns {string | undefined} */
function cleanId(v) {
  const s = str(v);
  if (s === undefined) return undefined;
  const id = s.replace(/\.$/, '');
  return ID_RE.test(id) ? id : undefined;
}

/**
 * Resolve a path and accept it only when it is `<cwd>/.kiro/specs/<...>/tasks.md`.
 * @param {string} p @param {string} cwd @returns {string | undefined}
 */
function underSpecs(p, cwd) {
  if (p.includes('\0')) return undefined;
  const abs = resolve(cwd, p);
  const rel = relative(resolve(cwd, '.kiro', 'specs'), abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  if (basename(abs).toLowerCase() !== 'tasks.md') return undefined;
  return abs;
}

/** @param {Record<string, unknown>} event @param {string} cwd @returns {{ tasksPath: string, taskId: string } | undefined} */
function fromEvent(event, cwd) {
  let taskId = cleanId(event.task_id) ?? cleanId(event.taskId);
  if (taskId === undefined) {
    // Kiro task text such as "4.2 Implement ...": the id is the first word.
    const name = str(event.task_name);
    if (name !== undefined) taskId = cleanId(name.split(/\s+/)[0]);
  }
  if (taskId === undefined) return undefined;

  /** @type {string | undefined} */
  let file;
  for (const key of TASKS_FILE_FIELDS) {
    file = str(event[key]);
    if (file !== undefined) break;
  }
  if (file === undefined) {
    const spec = str(event.spec) ?? str(event.spec_name);
    if (spec !== undefined) {
      if (/[\\/]/.test(spec) || /tasks\.md$/i.test(spec)) file = spec;
      else if (spec !== '.' && spec !== '..') file = `.kiro/specs/${spec}/tasks.md`;
    }
  }
  if (file === undefined) return undefined;
  const tasksPath = underSpecs(file, cwd);
  return tasksPath === undefined ? undefined : { tasksPath, taskId };
}

/** @param {string} value @param {string} cwd */
function fromEnv(value, cwd) {
  const at = value.lastIndexOf('#');
  if (at <= 0) return undefined;
  const taskId = cleanId(value.slice(at + 1));
  const tasksPath = underSpecs(value.slice(0, at).trim(), cwd);
  return taskId === undefined || tasksPath === undefined ? undefined : { tasksPath, taskId };
}

/**
 * Leaf tasks marked `- [-]` in one tasks.md text.
 * @param {string} text @returns {string[]}
 */
function inProgressLeaves(text) {
  const lines = text.split(/\r?\n/);
  const box = /^(\s*)- \[([ xX~-])\]\s+(\S+)/;
  /** @type {Array<{ indent: number, mark: string, word: string }>} */
  const items = [];
  for (const line of lines) {
    const m = box.exec(line);
    if (m) items.push({ indent: m[1]?.length ?? 0, mark: m[2] ?? '', word: m[3] ?? '' });
  }
  /** @type {string[]} */
  const out = [];
  items.forEach((it, i) => {
    if (it.mark !== '-') return;
    const next = items[i + 1];
    if (next !== undefined && next.indent > it.indent) return; // has sub-tasks: not a leaf
    const id = cleanId(it.word);
    if (id !== undefined) out.push(id);
  });
  return out;
}

/**
 * @param {unknown} event parsed hook event (any shape)
 * @param {Record<string, string | undefined>} env
 * @param {() => Array<{ tasksPath: string, text: string }>} readSpecs
 * @returns {{ tasksPath: string, taskId: string } | undefined}
 */
export function locateTask(event, env, readSpecs) {
  const ev = typeof event === 'object' && event !== null ? /** @type {Record<string, unknown>} */ (event) : {};
  const cwd = str(ev.cwd) ?? process.cwd();

  const a = fromEvent(ev, cwd);
  if (a !== undefined) return a;

  const e = str(env?.UNINVITED_TASK);
  if (e !== undefined) {
    const b = fromEnv(e, cwd);
    if (b !== undefined) return b;
  }

  /** @type {Array<{ tasksPath: string, taskId: string }>} */
  const found = [];
  try {
    for (const spec of readSpecs()) {
      if (typeof spec?.tasksPath !== 'string' || typeof spec.text !== 'string') continue;
      for (const taskId of inProgressLeaves(spec.text)) found.push({ tasksPath: spec.tasksPath, taskId });
    }
  } catch {
    return undefined;
  }
  return found.length === 1 ? found[0] : undefined;
}
