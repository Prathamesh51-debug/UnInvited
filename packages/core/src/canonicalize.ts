export type Json = null | boolean | number | string | readonly Json[] | { readonly [k: string]: Json };

/** Thrown when the input is not valid JSON data for RFC 8785 canonicalization. */
export class CanonicalizeError extends Error {
  readonly path: string;

  constructor(message: string, path = '$') {
    super(`${message} at ${path}`);
    this.name = 'CanonicalizeError';
    this.path = path;
  }
}

const MAX_DEPTH = 64;
// A high surrogate not followed by a low one, or a low surrogate not preceded by a high one.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function checkString(s: string, path: string): void {
  if (LONE_SURROGATE.test(s)) throw new CanonicalizeError('lone surrogate in string', path);
}

function serialize(value: unknown, path: string, depth: number): string {
  if (depth > MAX_DEPTH) throw new CanonicalizeError('nesting deeper than 64 levels', path);
  switch (typeof value) {
    case 'string':
      checkString(value, path);
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalizeError('NaN or infinite number', path);
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'object':
      break;
    default:
      throw new CanonicalizeError(`unsupported type ${typeof value}`, path);
  }
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      parts.push(serialize(value[i], `${path}[${i}]`, depth + 1));
    }
    return `[${parts.join(',')}]`;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new CanonicalizeError('object is not a plain object or array', path);
  }
  const obj = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(obj).sort()) {
    const keyPath = `${path}.${key}`;
    checkString(key, keyPath);
    parts.push(`${JSON.stringify(key)}:${serialize(obj[key], keyPath, depth + 1)}`);
  }
  return `{${parts.join(',')}}`;
}

/** RFC 8785 (JCS) canonical JSON text. Throws CanonicalizeError on non-JSON input. */
export function canonicalize(value: unknown): string {
  return serialize(value, '$', 0);
}
