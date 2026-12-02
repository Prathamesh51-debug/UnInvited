import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

const LIVE_URL = 'https://uninvited.onrender.com';
const HASHTAG = '#KiroweenHackathon26';
const MARKER = 'TODO(author):';

const readme = read('README.md');
const writeup = read('docs/kiro-writeup.md');
const posts = read('docs/post-drafts.md');
const video = read('docs/video-script.md');

function socialDraft(text: string): string {
  const section = text.split(/^## Social draft$/m)[1] ?? '';
  const match = /```text\r?\n([\s\S]*?)\r?\n```/.exec(section);
  return match?.[1] ?? '';
}

/** Seconds from the second column of the "Timed segments" table. */
function segmentSeconds(text: string): number[] {
  const section = text.split(/^## Timed segments$/m)[1]?.split(/^## /m)[0] ?? '';
  const seconds: number[] = [];
  for (const line of section.split(/\r?\n/)) {
    const cells = line.split('|').map((c) => c.trim());
    if (/^\d+$/.test(cells[1] ?? '') && /^\d+$/.test(cells[2] ?? '')) seconds.push(Number(cells[2]));
  }
  return seconds;
}

/** script name sets keyed by package name; the root package has the name "". */
function scriptsByPackage(): Map<string, Set<string>> {
  const dirs = ['.', 'spikes'];
  for (const parent of ['packages', 'apps']) {
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(`${parent}/${entry.name}`);
    }
  }
  const map = new Map<string, Set<string>>();
  for (const dir of dirs) {
    const file = join(root, dir, 'package.json');
    if (!existsSync(file)) continue;
    const json = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; scripts?: Record<string, string> };
    map.set(dir === '.' ? '' : (json.name ?? dir), new Set(Object.keys(json.scripts ?? {})));
  }
  return map;
}

function isShallowClone(): boolean {
  try {
    return execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim() === 'true';
  } catch {
    return false;
  }
}

const PNPM_BUILTINS = new Set(['install', 'i', 'add', 'exec', 'dlx', 'list', 'run']);

describe('README', () => {
  it('has no "Day 1" text and names the live URL', () => {
    expect(readme).not.toMatch(/Day 1/);
    expect(readme).toContain(LIVE_URL);
  });

  it('names only scripts that exist in the package.json files', () => {
    const packages = scriptsByPackage();
    const missing: string[] = [];
    let checked = 0;
    for (const line of readme.split(/\r?\n/)) {
      const match = /(?:^|\s|`)pnpm\s+([^`#]*)/.exec(line);
      if (!match) continue;
      const words = (match[1] ?? '').trim().split(/\s+/).filter(Boolean);
      let pkg = '';
      if (words[0] === '--filter' || words[0] === '-r') {
        if (words[0] === '--filter') {
          pkg = words[1] ?? '';
          words.splice(0, 2);
        } else {
          words.splice(0, 1);
        }
      }
      if (words[0] === 'run') words.shift();
      const script = words[0]?.replace(/;+$/, '');
      if (!script || script.startsWith('-') || script.startsWith('<') || PNPM_BUILTINS.has(script)) continue;
      if (/^[a-z]+:$/.test(script) || /^\d/.test(script)) continue; // prose such as "pnpm 10.34.9"
      checked += 1;
      if (words[0] === 'exec') continue;
      // `-r <script>` runs in any package; otherwise a named package or the root.
      const scripts = line.includes('pnpm -r') ? undefined : packages.get(pkg);
      const found = scripts
        ? scripts.has(script)
        : [...packages.values()].some((s) => s.has(script));
      if (!found) missing.push(`${pkg || '(root)'} ${script}`);
    }
    expect(checked).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });
});

describe('write-up', () => {
  it('has an author marker', () => {
    expect(writeup).toContain(MARKER);
  });

  it('names every directory in .kiro/specs/', () => {
    const specs = readdirSync(join(root, '.kiro/specs'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((name) => !writeup.includes(name))).toEqual([]);
  });

  // Skipped without .git, and on shallow clones (CI checkout depth 1) where cited commits are absent.
  it.skipIf(!existsSync(join(root, '.git')) || isShallowClone())('cites only commits reachable from main', () => {
    const cited = new Set([...writeup.matchAll(/`([0-9a-f]{7,40})`/g)].map((m) => m[1] as string));
    expect(cited.size).toBeGreaterThan(0);
    const log = execFileSync('git', ['log', 'main', '--format=%H'], { cwd: root, encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean);
    const unknown = [...cited].filter((hash) => !log.some((full) => full.startsWith(hash)));
    expect(unknown).toEqual([]);
  });
});

describe('post drafts', () => {
  it('has a social draft of at most 279 characters that starts with the hashtag', () => {
    const draft = socialDraft(posts);
    expect(draft.length).toBeGreaterThan(0);
    expect(draft.startsWith(HASHTAG)).toBe(true);
    expect(draft.length).toBeLessThanOrEqual(279);
    expect(draft).toContain(LIVE_URL);
  });
});

describe('video script', () => {
  it('has segments that sum to at most 170 seconds', () => {
    const seconds = segmentSeconds(video);
    expect(seconds.length).toBeGreaterThan(0);
    expect(seconds.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(170);
  });
});
