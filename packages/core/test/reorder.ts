import type { Json } from '../src/index.js';

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

/** Rebuilds every object with its keys in a seed-dependent order. */
export function reorder(v: Json, seed: number): Json {
  if (Array.isArray(v)) return v.map((x) => reorder(x, seed));
  if (v !== null && typeof v === 'object') {
    const keys = Object.keys(v).sort((a, b) => hash(seed + a) - hash(seed + b) || (a < b ? -1 : 1));
    return Object.fromEntries(keys.map((k) => [k, reorder((v as Record<string, Json>)[k] as Json, seed)]));
  }
  return v;
}
