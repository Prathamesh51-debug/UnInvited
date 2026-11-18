// Resource path normalization. Pure: no I/O, no Biscuit. It rejects and never rewrites,
// so the string that was checked is the string that gets forwarded.

export type ResourceReason =
  | 'not_absolute'
  | 'too_long'
  | 'control_char'
  | 'backslash'
  | 'encoded_separator'
  | 'dot_segment'
  | 'empty_segment';

export type NormalizeResult = { ok: true; path: string } | { ok: false; reason: ResourceReason };

export const MAX_RESOURCE_LENGTH = 1024;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const ENCODED = /%(?:2f|5c|2e|25)/i;
const DOTS_AND_SPACES = /^[. ]+$/;

export function normalizeResource(input: string): NormalizeResult {
  if (input.length > MAX_RESOURCE_LENGTH) return { ok: false, reason: 'too_long' };
  if (CONTROL.test(input)) return { ok: false, reason: 'control_char' };
  if (input.includes('\\')) return { ok: false, reason: 'backslash' };
  if (ENCODED.test(input)) return { ok: false, reason: 'encoded_separator' };
  if (!input.startsWith('/')) return { ok: false, reason: 'not_absolute' };
  const segments = input.slice(1).split('/');
  for (const seg of segments) {
    if (seg !== '' && DOTS_AND_SPACES.test(seg)) return { ok: false, reason: 'dot_segment' };
  }
  const last = segments.length - 1;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i] === '' && i !== last) return { ok: false, reason: 'empty_segment' };
  }
  return { ok: true, path: input };
}

// Same rules, and the prefix must end with '/'. A prefix without it is reported as
// 'empty_segment' (the final segment is missing).
export function normalizePrefix(input: string): NormalizeResult {
  const r = normalizeResource(input);
  if (!r.ok) return r;
  if (!input.endsWith('/')) return { ok: false, reason: 'empty_segment' };
  return r;
}
