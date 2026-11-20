/** Method and pattern matching. Patterns use `:name` segments; each matches one non-empty path segment. */

export interface Route<T> {
  method: string;
  pattern: string;
  value: T;
}

export type RouteMatch<T> =
  | { kind: 'match'; route: Route<T>; params: Record<string, string> }
  | { kind: 'not_found' }
  | { kind: 'method_not_allowed'; allow: string[] };

export interface Router<T> {
  match(method: string, path: string): RouteMatch<T>;
}

function split(path: string): string[] | undefined {
  if (!path.startsWith('/')) return undefined;
  return path === '/' ? [] : path.slice(1).split('/');
}

function matchPattern(pattern: string[], segments: string[]): Record<string, string> | undefined {
  if (pattern.length !== segments.length) return undefined;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i] as string;
    const s = segments[i] as string;
    if (p.startsWith(':')) {
      if (s.length === 0) return undefined;
      let decoded: string;
      try {
        decoded = decodeURIComponent(s);
      } catch {
        return undefined;
      }
      params[p.slice(1)] = decoded;
    } else if (p !== s) {
      return undefined;
    }
  }
  return params;
}

export function createRouter<T>(routes: readonly Route<T>[]): Router<T> {
  const compiled = routes.map((route) => ({ route, parts: split(route.pattern) ?? [] }));
  return {
    match(method, path) {
      const segments = split(path);
      if (segments === undefined) return { kind: 'not_found' };
      const allow: string[] = [];
      for (const { route, parts } of compiled) {
        const params = matchPattern(parts, segments);
        if (params === undefined) continue;
        if (route.method === method) return { kind: 'match', route, params };
        if (!allow.includes(route.method)) allow.push(route.method);
      }
      return allow.length > 0 ? { kind: 'method_not_allowed', allow } : { kind: 'not_found' };
    },
  };
}
