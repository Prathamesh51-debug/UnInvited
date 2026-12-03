/**
 * Secret detector for tool-call arguments (response-guards, requirement 4).
 *
 * Pure, total and deterministic. A finding holds a rule name and the top-level argument name only,
 * never any part of the matched text. All patterns are linear (no nested quantifiers).
 */

export type SecretRule =
  | 'pem_private_key'
  | 'aws_access_key_id'
  | 'github_token'
  | 'sk_key'
  | 'slack_token'
  | 'env_block';

export interface SecretFinding {
  rule: SecretRule;
  /** Top-level argument name, or '(argument)' when absent or not a safe name. Never the value. */
  arg: string;
}

export const SECRET_LIMITS = { depth: 8, nodes: 2000, chars: 262_144 } as const;

const PATTERNS: readonly (readonly [SecretRule, RegExp])[] = [
  ['pem_private_key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['aws_access_key_id', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['sk_key', /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/],
  ['slack_token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
];

const ENV_LINE = /^[A-Z][A-Z0-9_]{1,63}=\S.*$/;
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const FALLBACK_NAME = '(argument)';

function hasEnvBlock(text: string): boolean {
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (ENV_LINE.test(line)) {
      count += 1;
      if (count >= 3) return true;
    }
  }
  return false;
}

function scanText(text: string): SecretRule[] {
  const rules: SecretRule[] = [];
  for (const [rule, re] of PATTERNS) {
    if (re.test(text)) rules.push(rule);
  }
  if (text.includes('=') && hasEnvBlock(text)) rules.push('env_block');
  return rules;
}

export interface SecretScanResult {
  findings: SecretFinding[];
  /** True when SECRET_LIMITS (chars, nodes, or depth) stopped the scan before it finished. */
  truncated: boolean;
}

export function detectSecrets(args: unknown): SecretScanResult {
  const findings: SecretFinding[] = [];
  let truncated = false;
  try {
    const seenFindings = new Set<string>();
    let nodes = 0;
    let chars = 0;
    const visited = new WeakSet<object>();

    const record = (rule: SecretRule, name: string): void => {
      const arg = SAFE_NAME.test(name) ? name : FALLBACK_NAME;
      const key = `${rule}\u0000${arg}`;
      if (seenFindings.has(key)) return;
      seenFindings.add(key);
      findings.push({ rule, arg });
    };

    // Depth-first, preorder, children in key/index order, so results are deterministic.
    const walk = (root: unknown, rootDepth: number, name: string): void => {
      const stack: { value: unknown; depth: number }[] = [{ value: root, depth: rootDepth }];
      while (stack.length > 0) {
        const item = stack.pop();
        if (item === undefined) break;
        if (nodes >= SECRET_LIMITS.nodes || chars >= SECRET_LIMITS.chars) {
          // Only unscanned strings and containers can hide a secret.
          if (typeof item.value === 'string' || (typeof item.value === 'object' && item.value !== null)) {
            truncated = true;
          }
          return;
        }
        nodes += 1;
        try {
          const { value, depth } = item;
          if (typeof value === 'string') {
            const room = SECRET_LIMITS.chars - chars;
            if (value.length > room) truncated = true;
            const text = value.length > room ? value.slice(0, room) : value;
            chars += text.length;
            for (const rule of scanText(text)) record(rule, name);
            continue;
          }
          if (typeof value !== 'object' || value === null) continue;
          if (depth >= SECRET_LIMITS.depth) {
            truncated = true;
            continue;
          }
          if (visited.has(value)) continue;
          visited.add(value);
          const children: unknown[] = [];
          if (Array.isArray(value)) {
            const len = Math.min(value.length, SECRET_LIMITS.nodes);
            if (value.length > len) truncated = true;
            for (let i = 0; i < len; i += 1) {
              try {
                children.push(value[i]);
              } catch {
                // hostile getter: skip this element
              }
            }
          } else {
            const keys = Object.keys(value);
            const len = Math.min(keys.length, SECRET_LIMITS.nodes);
            if (keys.length > len) truncated = true;
            for (let i = 0; i < len; i += 1) {
              try {
                children.push((value as Record<string, unknown>)[keys[i] as string]);
              } catch {
                // hostile getter: skip this property
              }
            }
          }
          for (let i = children.length - 1; i >= 0; i -= 1) {
            stack.push({ value: children[i], depth: depth + 1 });
          }
        } catch {
          // hostile value: skip this node, keep what we have
        }
      }
    };

    if (typeof args === 'string') {
      walk(args, 0, FALLBACK_NAME);
    } else if (typeof args === 'object' && args !== null) {
      if (Array.isArray(args)) {
        walk(args, 0, FALLBACK_NAME);
      } else {
        visited.add(args);
        let keys: string[] = [];
        try {
          keys = Object.keys(args);
        } catch {
          keys = [];
        }
        for (const key of keys) {
          if (nodes >= SECRET_LIMITS.nodes || chars >= SECRET_LIMITS.chars) {
            truncated = true;
            break;
          }
          let child: unknown;
          try {
            child = (args as Record<string, unknown>)[key];
          } catch {
            continue;
          }
          walk(child, 1, key);
        }
      }
    }
  } catch {
    // total: an unexpected failure means the scan is incomplete
    truncated = true;
  }
  return { findings, truncated };
}
