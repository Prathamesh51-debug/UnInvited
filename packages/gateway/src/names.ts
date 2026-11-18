export const ALIAS_PATTERN = /^[a-z][a-z0-9]{0,15}$/;
export const MAX_PREFIXED_NAME = 128;

export function prefixName(alias: string, tool: string): string | undefined {
  const name = `${alias}__${tool}`;
  return name.length > MAX_PREFIXED_NAME ? undefined : name;
}

/** Splits at the first `__`; the alias has no underscore, so the split is unambiguous. */
export function splitName(name: string): { alias: string; tool: string } | undefined {
  const i = name.indexOf('__');
  if (i < 0) return undefined;
  const alias = name.slice(0, i);
  if (!ALIAS_PATTERN.test(alias)) return undefined;
  return { alias, tool: name.slice(i + 2) };
}