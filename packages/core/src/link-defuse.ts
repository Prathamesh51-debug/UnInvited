// Link defuser: removes image links (and optionally URL queries) from tool-result text so that a
// result cannot make a client fetch a URL that carries data. Pure and total.
//
// One left-to-right scan over the first 1 MiB. Every construct is parsed with a bounded lookahead
// and a global work budget, so total work is linear in the input. No regular expression is used
// for scanning (one linear `test` is used as a fast path).

export type LinkMode = 'off' | 'images' | 'images-and-queries';

/** Only this many leading characters are processed; the rest is kept as is. */
const MAX_CHARS = 1_048_576;
/** Longest lookahead for one construct (image, tag, URL). */
const MAX_CONSTRUCT = 16_384;
/** Total lookahead steps allowed per call; when spent, further constructs are left unparsed. */
const WORK_BUDGET = 32 * 1_048_576;

interface Edit {
  start: number;
  end: number;
  text: string;
}

interface Def {
  url: string;
  start: number;
  end: number; // includes the trailing newline
}

const FAST_PATH = /http|!\[|<img/i;

function isWs(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c;
}

function hostOf(url: string): string | undefined {
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return host === '' ? undefined : host;
  } catch {
    return undefined;
  }
}

function normLabel(label: string): string {
  let out = '';
  let space = false;
  for (let i = 0; i < label.length; i++) {
    if (isWs(label.charCodeAt(i))) {
      space = out !== '';
      continue;
    }
    if (space) out += ' ';
    space = false;
    out += label[i];
  }
  return out.toLowerCase();
}

function replacement(host: string | undefined): string {
  return host === undefined ? '[image removed]' : `[image removed: ${host}]`;
}

function matchesAt(s: string, i: number, lower: string): boolean {
  if (i + lower.length > s.length) return false;
  for (let k = 0; k < lower.length; k++) {
    if ((s.charCodeAt(i + k) | 0x20) !== lower.charCodeAt(k)) return false;
  }
  return true;
}

export interface LinkDefuseResult {
  text: string;
  /** True when MAX_CHARS or WORK_BUDGET stopped full processing of the input. */
  truncated: boolean;
}

/** Total function: returns the defused text and drops the truncation flag. */
export function defuseLinks(s: string, mode: LinkMode, allowHosts?: readonly string[]): string {
  return defuseLinksChecked(s, mode, allowHosts).text;
}

/** Like defuseLinks, but reports whether the input was too large or complex to process fully. */
export function defuseLinksChecked(s: string, mode: LinkMode, allowHosts?: readonly string[]): LinkDefuseResult {
  if (mode === 'off' || s === '') return { text: s, truncated: false };
  let truncated = s.length > MAX_CHARS;
  if (!FAST_PATH.test(s)) return { text: s, truncated };

  const text = s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s;
  const tail = s.length > MAX_CHARS ? s.slice(MAX_CHARS) : '';
  const n = text.length;
  const allowed = new Set<string>();
  for (const h of allowHosts ?? []) allowed.add(h.toLowerCase());
  const queries = mode === 'images-and-queries';

  let work = 0;
  const edits: Edit[] = [];
  let defs: Map<string, Def> | undefined;
  const usedDefs = new Set<string>();

  const limitFor = (from: number): number => {
    const lim = Math.min(n, from + MAX_CONSTRUCT);
    work += lim - from;
    if (work > WORK_BUDGET) {
      truncated = true;
      return from;
    }
    return lim;
  };

  const loadDefs = (): Map<string, Def> => {
    const map = new Map<string, Def>();
    let ls = 0;
    while (ls < n) {
      let le = text.indexOf('\n', ls);
      if (le === -1) le = n;
      let p = ls;
      let spaces = 0;
      while (p < le && text.charCodeAt(p) === 0x20 && spaces < 3) {
        p++;
        spaces++;
      }
      if (text.charCodeAt(p) === 0x5b) {
        let q = p + 1;
        const labelEnd = Math.min(le, p + 1000);
        while (q < labelEnd && text.charCodeAt(q) !== 0x5d && text.charCodeAt(q) !== 0x5b) q++;
        if (q < labelEnd && text.charCodeAt(q) === 0x5d && text.charCodeAt(q + 1) === 0x3a) {
          const label = normLabel(text.slice(p + 1, q));
          let u = q + 2;
          while (u < le && isWs(text.charCodeAt(u))) u++;
          let url = '';
          if (text.charCodeAt(u) === 0x3c) {
            let v = u + 1;
            while (v < le && text.charCodeAt(v) !== 0x3e) v++;
            url = text.slice(u + 1, v);
          } else {
            let v = u;
            while (v < le && !isWs(text.charCodeAt(v))) v++;
            url = text.slice(u, v);
          }
          if (label !== '' && url !== '' && !map.has(label)) {
            map.set(label, { url, start: ls, end: Math.min(n, le + 1) });
          }
        }
      }
      ls = le + 1;
    }
    return map;
  };

  // Parses an image starting at text[i] === '!' and text[i+1] === '['. Returns the end index
  // (exclusive) and either the inline url or the reference label.
  const parseImage = (
    i: number,
  ): { end: number; url?: string; label?: string } | undefined => {
    const lim = limitFor(i);
    if (lim === i) return undefined;
    let j = i + 2;
    let depth = 1;
    while (j < lim) {
      const c = text.charCodeAt(j);
      if (c === 0x5c) {
        j += 2;
        continue;
      }
      if (c === 0x5b) depth++;
      else if (c === 0x5d && --depth === 0) break;
      j++;
    }
    if (depth !== 0 || j >= lim) return undefined;
    const alt = text.slice(i + 2, j);
    const k = j + 1;
    const next = text.charCodeAt(k);
    if (next === 0x28) {
      let p = k + 1;
      while (p < lim && isWs(text.charCodeAt(p))) p++;
      let url: string;
      if (text.charCodeAt(p) === 0x3c) {
        let q = p + 1;
        while (q < lim && text.charCodeAt(q) !== 0x3e && text.charCodeAt(q) !== 0x0a) q++;
        if (q >= lim || text.charCodeAt(q) !== 0x3e) return undefined;
        url = text.slice(p + 1, q);
        p = q + 1;
      } else {
        let paren = 0;
        let q = p;
        while (q < lim) {
          const c = text.charCodeAt(q);
          if (isWs(c)) break;
          if (c === 0x28) paren++;
          else if (c === 0x29) {
            if (paren === 0) break;
            paren--;
          } else if (c === 0x5c) q++;
          q++;
        }
        if (q >= lim) return undefined;
        url = text.slice(p, q);
        p = q;
      }
      while (p < lim && isWs(text.charCodeAt(p))) p++;
      const t = text.charCodeAt(p);
      if (t === 0x22 || t === 0x27 || t === 0x28) {
        const closer = t === 0x28 ? 0x29 : t;
        p++;
        while (p < lim && text.charCodeAt(p) !== closer) {
          if (text.charCodeAt(p) === 0x5c) p++;
          p++;
        }
        if (p >= lim) return undefined;
        p++;
        while (p < lim && isWs(text.charCodeAt(p))) p++;
      }
      if (p >= lim || text.charCodeAt(p) !== 0x29) return undefined;
      return { end: p + 1, url };
    }
    if (next === 0x5b) {
      let q = k + 1;
      while (q < lim && text.charCodeAt(q) !== 0x5d && text.charCodeAt(q) !== 0x5b) q++;
      if (q >= lim || text.charCodeAt(q) !== 0x5d) return undefined;
      const id = text.slice(k + 1, q);
      return { end: q + 1, label: normLabel(id === '' ? alt : id) };
    }
    return undefined;
  };

  // Parses an <img ...> tag at text[i] === '<'. Returns the end and the src value, if any.
  const parseImgTag = (i: number): { end: number; src?: string } | undefined => {
    const lim = limitFor(i);
    if (lim === i) return undefined;
    let p = i + 4;
    const after = text.charCodeAt(p);
    if (!(isWs(after) || after === 0x2f || after === 0x3e)) return undefined;
    let src: string | undefined;
    while (p < lim) {
      const c = text.charCodeAt(p);
      if (c === 0x3e) return { end: p + 1, src };
      if (isWs(c) || c === 0x2f) {
        p++;
        continue;
      }
      const nameStart = p;
      while (p < lim) {
        const d = text.charCodeAt(p);
        if (isWs(d) || d === 0x3d || d === 0x2f || d === 0x3e) break;
        p++;
      }
      const name = text.slice(nameStart, p).toLowerCase();
      while (p < lim && isWs(text.charCodeAt(p))) p++;
      if (text.charCodeAt(p) !== 0x3d) {
        if (p === nameStart) p++;
        continue;
      }
      p++;
      while (p < lim && isWs(text.charCodeAt(p))) p++;
      const q = text.charCodeAt(p);
      let value: string;
      if (q === 0x22 || q === 0x27) {
        const close = text.indexOf(q === 0x22 ? '"' : "'", p + 1);
        if (close === -1 || close >= lim) return undefined;
        value = text.slice(p + 1, close);
        p = close + 1;
      } else {
        const vs = p;
        while (p < lim && !isWs(text.charCodeAt(p)) && text.charCodeAt(p) !== 0x3e) p++;
        value = text.slice(vs, p);
      }
      if (name === 'src' && src === undefined) src = value;
    }
    return undefined;
  };

  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0x21 && text.charCodeAt(i + 1) === 0x5b) {
      const img = parseImage(i);
      if (img !== undefined) {
        let url = img.url;
        if (img.label !== undefined) {
          if (defs === undefined) defs = loadDefs();
          url = defs.get(img.label)?.url;
        }
        const host = url === undefined ? undefined : hostOf(url);
        if (host !== undefined && allowed.has(host)) {
          i += 2; // keep the image; still scan its alt text
          continue;
        }
        edits.push({ start: i, end: img.end, text: replacement(host) });
        if (img.label !== undefined) usedDefs.add(img.label);
        i = img.end;
        continue;
      }
      i += 2;
      continue;
    }
    if (c === 0x3c && matchesAt(text, i + 1, 'img')) {
      const tag = parseImgTag(i);
      if (tag !== undefined) {
        const host = tag.src === undefined ? undefined : hostOf(tag.src);
        if (host !== undefined && allowed.has(host)) {
          i = tag.end;
          continue;
        }
        edits.push({ start: i, end: tag.end, text: replacement(host) });
        i = tag.end;
        continue;
      }
      i++;
      continue;
    }
    if (queries && (c === 0x68 || c === 0x48)) {
      const scheme = matchesAt(text, i, 'https://') ? 8 : matchesAt(text, i, 'http://') ? 7 : 0;
      if (scheme > 0) {
        const lim = limitFor(i);
        let p = i + scheme;
        if (lim > i) {
          if (text.charCodeAt(p) === 0x5b) {
            while (p < lim && text.charCodeAt(p) !== 0x5d) p++;
            if (p < lim) p++;
          }
          let paren = 0;
          let cut = -1;
          while (p < lim) {
            const d = text.charCodeAt(p);
            if (isWs(d) || d === 0x3c || d === 0x3e || d === 0x22 || d === 0x27 || d === 0x60 || d === 0x5d) break;
            if (d === 0x28) paren++;
            else if (d === 0x29) {
              if (paren === 0) break;
              paren--;
            } else if ((d === 0x3f || d === 0x23) && cut === -1) cut = p;
            p++;
          }
          if (cut !== -1) {
            const host = hostOf(text.slice(i, cut));
            if (host === undefined || !allowed.has(host)) {
              edits.push({ start: cut, end: p, text: '' });
            }
          }
          i = Math.max(p, i + scheme);
          continue;
        }
      }
    }
    i++;
  }

  if (defs !== undefined) {
    for (const label of usedDefs) {
      const def = defs.get(label);
      if (def === undefined) continue;
      const host = hostOf(def.url);
      if (host !== undefined && allowed.has(host)) continue;
      edits.push({ start: def.start, end: def.end, text: '' });
    }
  }

  if (edits.length === 0) return { text: s, truncated };
  edits.sort((a, b) => a.start - b.start || b.end - a.end);

  let out = '';
  let cursor = 0;
  for (const e of edits) {
    if (e.start < cursor) continue; // overlaps an earlier edit
    out += text.slice(cursor, e.start);
    // A '!' directly before the replacement would make "![image removed...](...)" an image again.
    out += e.text.startsWith('[') && out.endsWith('!') ? ' ' + e.text : e.text;
    cursor = e.end;
  }
  out += text.slice(cursor);
  return { text: out + tail, truncated };
}
