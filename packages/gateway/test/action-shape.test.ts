import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

type Use = { action: string; sha: string; comment: string };

const usesIn = (text: string): Use[] =>
  [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)[ \t]*(#[^\n]*)?$/gm)].map((m) => {
    const ref = m[1] ?? '';
    const at = ref.lastIndexOf('@');
    return { action: ref.slice(0, at), sha: ref.slice(at + 1), comment: m[2] ?? '' };
  });

describe('action/action.yml shape', () => {
  const action = read('action/action.yml');
  const readme = read('action/README.md');
  const ci = read('.github/workflows/ci.yml');

  it('is a composite action with the expected inputs', () => {
    expect(action).toMatch(/^runs:\n {2}using: composite$/m);
    expect(action).toMatch(/^ {2}config-path:/m);
    expect(action).toMatch(/^ {2}working-directory:/m);
  });

  it('pins every uses: to a 40-hex SHA with a # v comment', () => {
    const uses = usesIn(action);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) {
      expect(u.sha, u.action).toMatch(/^[0-9a-f]{40}$/);
      expect(u.comment, u.action).toMatch(/^# v\d/);
    }
  });

  it('uses the same SHA as ci.yml for the same action', () => {
    const ciUses = usesIn(ci);
    for (const u of usesIn(action)) {
      const same = ciUses.filter((c) => c.action === u.action);
      expect(same.length, `${u.action} not found in ci.yml`).toBeGreaterThan(0);
      for (const c of same) expect(c.sha, u.action).toBe(u.sha);
    }
  });

  it('never interpolates inputs inside a run: script', () => {
    const lines = action.split('\n');
    lines.forEach((line, i) => {
      if (/^\s*run:/.test(line)) {
        // single-line run, or the block scalar lines that follow it
        const body = [line];
        if (/run:\s*[|>]/.test(line)) {
          const indent = (line.match(/^\s*/) ?? [''])[0].length;
          for (let j = i + 1; j < lines.length; j++) {
            const l = lines[j] ?? '';
            if (l.trim() !== '' && (l.match(/^\s*/) ?? [''])[0].length <= indent) break;
            body.push(l);
          }
        }
        expect(body.join('\n')).not.toMatch(/\$\{\{/);
      }
    });
    expect(action).toMatch(/^\s+env:\n\s+\w+: \$\{\{ inputs\.config-path \}\}$/m);
  });

  it('the run step calls diff --ci', () => {
    expect(action).toMatch(/^\s+run: .*uninvited\.mjs diff --ci\b/m);
  });

  it('README states permissions: contents: read and has no floating tags', () => {
    expect(readme).toContain('permissions: contents: read');
    expect(readme).toMatch(/^permissions:\n {2}contents: read$/m);
    for (const u of usesIn(readme)) {
      if (u.sha.startsWith('<')) continue; // placeholder for the reader's own commit SHA
      expect(u.sha, u.action).toMatch(/^[0-9a-f]{40}$/);
    }
    expect(readme).not.toMatch(/@(v\d[\w.]*|main|master|latest)\b/);
  });
});
