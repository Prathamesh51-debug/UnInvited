/**
 * Input rules shared by every `WorkspaceStore` implementation, so the memory and SQLite stores accept
 * and reject exactly the same values.
 *
 * Why reject NUL instead of storing BLOBs: node:sqlite truncates a TEXT bind at the first NUL, so
 * "a\u0000" would be stored and found as "a". Rejecting NUL keeps TEXT columns, `LIKE`-free equality
 * and plain JSON columns, needs no schema change, and no hosted value (ids, hashes, lock text, audit
 * lines, URLs) has a legitimate NUL. A BLOB round trip would have to be applied to every column and
 * every key comparison in both stores.
 */

/** Same alphabet and bounds as ids from `newWorkspaceKey()` (base64url), with room for longer ids. */
const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class StoreValueError extends TypeError {
  constructor(what: string, reason: string) {
    super(`${what} ${reason}`);
    this.name = 'StoreValueError';
  }
}

export function isWorkspaceId(id: unknown): id is string {
  return typeof id === 'string' && WORKSPACE_ID.test(id);
}

/** Throws `StoreValueError` unless `id` matches the workspace id format. */
export function assertWorkspaceId(id: unknown): asserts id is string {
  if (!isWorkspaceId(id)) throw new StoreValueError('workspace id', 'must match [A-Za-z0-9_-]{1,64}');
}

/** Throws `StoreValueError` if any string in `value` (including object keys, at any depth) holds a NUL. */
export function assertNoNul(value: unknown, what: string): void {
  if (typeof value === 'string') {
    if (value.includes('\u0000')) throw new StoreValueError(what, 'must not contain NUL');
  } else if (Array.isArray(value)) {
    for (const v of value) assertNoNul(v, what);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertNoNul(k, what);
      assertNoNul(v, what);
    }
  }
}
