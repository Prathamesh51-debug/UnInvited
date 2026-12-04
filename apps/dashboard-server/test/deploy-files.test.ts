import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

describe('deploy files', () => {
  const dockerfile = read('Dockerfile');

  it('Dockerfile runs as a non-root user with a health check and Corepack', () => {
    expect(dockerfile).toMatch(/^USER app$/m);
    expect(dockerfile).not.toMatch(/^USER root$/m);
    expect(dockerfile).toMatch(/^HEALTHCHECK /m);
    expect(dockerfile).toMatch(/corepack enable/);
    expect(dockerfile).toMatch(/HOST=0\.0\.0\.0/);
    expect(dockerfile).toMatch(/--frozen-lockfile/);
  });

  it('Dockerfile copies no env files and does not bake in ALLOWED_HOSTS', () => {
    expect(dockerfile).not.toMatch(/COPY[^\n]*\.env/);
    expect(dockerfile).not.toMatch(/^ENV[^\n]*ALLOWED_HOSTS=/m);
  });

  it('.dockerignore lists the required entries', () => {
    const lines = read('.dockerignore').split('\n').map((l) => l.trim());
    for (const entry of ['.git', '**/node_modules', '**/dist', '.env*', '*.key', '*.pem', '.vscode', '.kiro', '.uninvited']) {
      expect(lines).toContain(entry);
    }
    expect(lines.some((l) => l.startsWith('spikes'))).toBe(true);
  });

  it('deploy.md names the variables and both hosts', () => {
    const doc = read('docs/deploy.md');
    for (const word of ['PORT', 'HOST', 'ALLOWED_HOSTS', 'Fly.io', 'Render']) {
      expect(doc).toContain(word);
    }
  });

  it('README links the website early and the guide links limits and regression results', () => {
    const readme = read('README.md');
    const head = readme.split('\n').slice(0, 12).join('\n');
    const guide = read('docs/how-uninvited-works.md');
    expect(head).toMatch(/\]\(https:\/\/uninvited\.onrender\.com\/?\)/);
    expect(head).toContain('](docs/how-uninvited-works.md)');
    expect(guide).toContain('](limits.md)');
    expect(guide).toContain('](attack-results.md)');
  });

  it('every docs/*.md link in the README resolves to an existing file', () => {
    const readme = read('README.md');
    const targets = [...readme.matchAll(/\]\((docs\/[^)#\s]+\.md)(?:#[^)]*)?\)/g)].map((m) => m[1] as string);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((t) => !existsSync(new URL(t, root)))).toEqual([]);
  });

  it('docs/limits.md has the limitations section', () => {
    const limits = read('docs/limits.md');
    expect(limits).toMatch(/^# Non-goals and limitations$/m);
    for (const phrase of ['information-flow', 'not pinned', '`shell` is not protected', 'argv', 'scripted agents']) {
      expect(limits).toContain(phrase);
    }
  });
  it('ci.yml builds the image with read-only permissions', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain('docker build -t uninvited-dashboard:ci .');
    expect(ci).toMatch(/permissions:\n  contents: read/);
  });
});