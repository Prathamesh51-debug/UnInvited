// Hidden-text stripper and deep string mapper (response-guards).
//
// stripHiddenText removes Unicode tag characters (U+E0000 to U+E007F), which render as nothing
// but can carry instructions to a model. Valid emoji tag sequences (the flags of England,
// Scotland, and Wales) are kept: U+1F3F4, then one or more tag characters U+E0020 to U+E007E,
// then the cancel tag U+E007F.

const BLACK_FLAG = 0x1f3f4;
const TAG_MIN = 0xe0000;
const TAG_MAX = 0xe007f;
const TAG_SPEC_MIN = 0xe0020;
const TAG_SPEC_MAX = 0xe007e;
const TAG_CANCEL = 0xe007f;

const HAS_TAG = /[\u{E0000}-\u{E007F}]/u;

function isTag(cp: number): boolean {
  return cp >= TAG_MIN && cp <= TAG_MAX;
}

/** Decoded bodies of the real subdivision flags: England, Scotland, Wales. */
export const ALLOWED_TAG_BODIES: readonly string[] = ['gbeng', 'gbsct', 'gbwls'];

function isAllowedBody(tags: string[]): boolean {
  let body = '';
  for (const t of tags) body += String.fromCharCode((t.codePointAt(0) as number) - 0xe0000);
  return ALLOWED_TAG_BODIES.includes(body);
}

/** Removes tag characters outside valid emoji tag sequences. Returns the same string when none exist. */
export function stripHiddenText(s: string): string {
  if (typeof s !== 'string' || !HAS_TAG.test(s)) return s;
  const cps = Array.from(s);
  let out = '';
  for (let i = 0; i < cps.length; i++) {
    const ch = cps[i] as string;
    const cp = ch.codePointAt(0) as number;
    if (cp === BLACK_FLAG) {
      // Collect the run of tag characters after the flag.
      let j = i + 1;
      let validBody = true;
      let bodyLen = 0;
      while (j < cps.length && isTag((cps[j] as string).codePointAt(0) as number)) {
        const t = (cps[j] as string).codePointAt(0) as number;
        if (t === TAG_CANCEL) break;
        if (t < TAG_SPEC_MIN || t > TAG_SPEC_MAX) validBody = false;
        bodyLen++;
        j++;
      }
      const terminated =
        j < cps.length && (cps[j] as string).codePointAt(0) === TAG_CANCEL;
      if (terminated && validBody && bodyLen > 0 && isAllowedBody(cps.slice(i + 1, j))) {
        out += cps.slice(i, j + 1).join('');
        i = j;
      } else {
        // Unterminated or malformed run: keep the flag, drop the tags. The cancel tag, if
        // present, is dropped with the run.
        out += ch;
        i = terminated ? j : j - 1;
      }
      continue;
    }
    if (isTag(cp)) continue;
    out += ch;
  }
  return out;
}

export const MAP_LIMITS = { depth: 32, nodes: 20_000 } as const;

/**
 * Applies `fn` to every string value in plain objects and arrays, up to depth 32 and 20000 nodes.
 * Keys and non-string values are unchanged, and the shape is preserved. Values beyond a limit,
 * cyclic references, and anything that throws while being read are returned unchanged. Never throws.
 */
export function mapStrings(v: unknown, fn: (s: string) => string): unknown {
  try {
    return walk(v, fn, 0, { nodes: 0, strict: false });
  } catch {
    return v;
  }
}

/** Maps a JSON value, rejecting it if any part cannot be inspected within the limits. */
export function mapStringsStrict(v: unknown, fn: (s: string) => string): unknown {
  return walk(v, fn, 0, { nodes: 0, strict: true });
}

interface Budget {
  nodes: number;
  strict: boolean;
}

function incomplete(v: unknown, budget: Budget): unknown {
  if (budget.strict) throw new Error('cannot inspect the entire structured result');
  return v;
}

function walk(v: unknown, fn: (s: string) => string, depth: number, budget: Budget): unknown {
  if (budget.nodes >= MAP_LIMITS.nodes) return incomplete(v, budget);
  budget.nodes++;
  if (typeof v === 'string') {
    try {
      return fn(v);
    } catch {
      return incomplete(v, budget);
    }
  }
  if (v === null || typeof v !== 'object') return v;
  if (depth >= MAP_LIMITS.depth) return incomplete(v, budget);
  try {
    if (Array.isArray(v)) {
      if (budget.strict && v.length > MAP_LIMITS.nodes - budget.nodes) return incomplete(v, budget);
      const out: unknown[] = new Array(v.length);
      for (let i = 0; i < v.length; i++) out[i] = walk(v[i], fn, depth + 1, budget);
      return out;
    }
    const proto = Object.getPrototypeOf(v) as unknown;
    if (proto !== Object.prototype && proto !== null) return incomplete(v, budget);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v)) {
      Object.defineProperty(out, key, {
        value: walk((v as Record<string, unknown>)[key], fn, depth + 1, budget),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } catch {
    return incomplete(v, budget);
  }
}
