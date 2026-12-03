import { defuseLinksChecked, mapStringsStrict, stripHiddenText } from '@uninvited/core';
import type { LinkMode } from '@uninvited/core';

/** Structural subset of the gateway `linkGuard` config section. */
export interface LinkGuardSettings {
  mode: LinkMode;
  allowHosts?: readonly string[];
}

/** Thrown by guardResult when the link defuser stopped before finishing; the result must be denied. */
export class LinkDefuseTruncatedError extends Error {
  constructor() {
    super('link defuse truncated');
    this.name = 'LinkDefuseTruncatedError';
  }
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Guards a tool result on its way to the agent. Text_Surfaces: `content[]` text items,
 * `content[].resource.text`, and every string in `structuredContent`. Hidden text is stripped first,
 * then links are defused (skipped when `linkGuard` is absent or `off`). Returns a new object and
 * leaves the input untouched. Throws LinkDefuseTruncatedError when the link
 * defuser could not process all of a text; the proxy already denies on a throw from this function.
 */
export function guardResult<T>(result: T, linkGuard?: LinkGuardSettings): T {
  if (!isObj(result)) return result;
  const mode = linkGuard?.mode ?? 'off';
  const fn = (s: string): string => {
    const stripped = stripHiddenText(s);
    if (mode === 'off') return stripped;
    const checked = defuseLinksChecked(stripped, mode, linkGuard?.allowHosts);
    if (checked.truncated) throw new LinkDefuseTruncatedError();
    return checked.text;
  };
  const out: Obj = { ...result };
  if (Array.isArray(result['content'])) {
    out['content'] = (result['content'] as unknown[]).map((item) => {
      if (!isObj(item)) return item;
      if (item['type'] === 'text' && typeof item['text'] === 'string') {
        return { ...item, text: fn(item['text']) };
      }
      const res = item['resource'];
      if (item['type'] === 'resource' && isObj(res) && typeof res['text'] === 'string') {
        return { ...item, resource: { ...res, text: fn(res['text']) } };
      }
      return item;
    });
  }
  if (result['structuredContent'] !== undefined) {
    out['structuredContent'] = mapStringsStrict(result['structuredContent'], fn);
  }
  return out as T;
}

/**
 * Guards a tool definition listed to the agent: hidden text only, over `description` and each
 * inputSchema property `description` and `title`. The original is untouched (fingerprints use it).
 */
export function guardTool<T>(def: T): T {
  if (!isObj(def)) return def;
  const out: Obj = { ...def };
  if (typeof def['description'] === 'string') out['description'] = stripHiddenText(def['description']);
  const schema = def['inputSchema'];
  if (isObj(schema) && isObj(schema['properties'])) {
    const props: Obj = {};
    for (const [name, p] of Object.entries(schema['properties'])) {
      if (!isObj(p)) {
        props[name] = p;
        continue;
      }
      const q: Obj = { ...p };
      if (typeof p['description'] === 'string') q['description'] = stripHiddenText(p['description']);
      if (typeof p['title'] === 'string') q['title'] = stripHiddenText(p['title']);
      props[name] = q;
    }
    out['inputSchema'] = { ...schema, properties: props };
  }
  return out as T;
}
