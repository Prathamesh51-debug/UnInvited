// Secret scanner rules. Node built-ins only. Findings never carry the matched text.

const PEM_MARKER = '-----BEGIN';
const PRIVATE_KEY = /ed25519-private\/[0-9a-fA-F]{8,}/;
const LONG_TOKEN = /[A-Za-z0-9_\-+/=]{120,}/;

/** @param {string} p */
function normalizePath(p) {
  return p.replace(/\\/g, '/');
}

/** Convert a glob (`*` within a segment, `**` across segments) to a RegExp. */
function globToRegExp(glob) {
  const g = normalizePath(glob);
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g.charAt(i);
    if (c === '*') {
      if (g.charAt(i + 1) === '*') {
        i++;
        if (g.charAt(i + 1) === '/') {
          i++;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else {
      out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

export function isAllowedPath(path, allow) {
  const p = normalizePath(path);
  return allow.paths.some((glob) => globToRegExp(glob).test(p));
}

export function scanLine(line, path, lineNo, allow) {
  if (isAllowedPath(path, allow)) return [];
  let text = line;
  for (const s of allow.strings) {
    if (s.length > 0) text = text.split(s).join(' ');
  }
  const findings = [];
  if (text.includes(PEM_MARKER)) findings.push({ rule: 'pem-marker', path, line: lineNo });
  if (PRIVATE_KEY.test(text)) findings.push({ rule: 'private-key-prefix', path, line: lineNo });
  if (LONG_TOKEN.test(text)) findings.push({ rule: 'long-token', path, line: lineNo });
  return findings;
}

export function scanPath(path, allow) {
  if (isAllowedPath(path, allow)) return [];
  const p = normalizePath(path);
  const base = p.slice(p.lastIndexOf('/') + 1);
  const findings = [];
  if ((base === '.env' || base.startsWith('.env.')) && base !== '.env.example') {
    findings.push({ rule: 'env-file', path, line: 0 });
  }
  if (base.endsWith('.key') || base.endsWith('.pem')) {
    findings.push({ rule: 'key-file', path, line: 0 });
  }
  return findings;
}

/** One output line per finding: rule, short commit, path, line. Never the matched text. */
export function formatFinding(finding, commit) {
  const short = commit.slice(0, 8);
  return `${finding.rule} ${short} ${finding.path}:${finding.line}`;
}

/** Parse and validate allowlist JSON text. Throws Error with a plain message on bad input. */
export function parseAllowlist(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('allowlist is not valid JSON');
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('allowlist must be an object');
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'paths' && key !== 'strings' && key !== 'reasons') {
      throw new Error(`allowlist has unknown key: ${key}`);
    }
  }
  for (const key of ['paths', 'strings']) {
    const value = raw[key];
    if (!Array.isArray(value) || !value.every((e) => typeof e === 'string' && e.length > 0)) {
      throw new Error(`allowlist.${key} must be an array of non-empty strings`);
    }
  }
  return { paths: raw.paths, strings: raw.strings };
}
