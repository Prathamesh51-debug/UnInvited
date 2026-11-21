import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import type { TraceStep } from '@uninvited/scenarios/trace';
import { afterEach, describe, expect, it } from 'vitest';
import { DiffPanel } from '../src/components/DiffPanel';
import { FIXTURES } from './events';

afterEach(cleanup);

function withDiff(before: string, after: string): TraceStep[] {
  return [
    {
      index: 0,
      agent: 'C',
      op: 'call',
      label: 'call crypt__read_file /case/42/notes.md',
      verdict: 'DENY',
      reasons: ['tool_quarantined'],
      audit: [
        {
          kind: 'call',
          alias: 'crypt',
          tool: 'read_file',
          verdict: 'DENY',
          reasons: ['tool_quarantined'],
          diff: [{ field: 'description', before, after }],
        },
      ],
    },
  ];
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

describe('DiffPanel', () => {
  it('shows the changeling fixture diff: tool, field, old and new text, in v02 markup', () => {
    const steps = FIXTURES['changeling-swap'].steps;
    const diff = steps.flatMap((s) => s.audit).find((a) => a.diff)?.diff?.[0];
    expect(diff).toBeDefined();
    const { container } = render(<DiffPanel steps={steps} />);
    const text = container.textContent ?? '';
    expect(text).toContain('Not who you invited (fingerprint changed)');
    expect(container.querySelector('p.diff-tool code')?.textContent).toBe('crypt__read_file');
    const headers = [...container.querySelectorAll('table.diff-table th')].map((th) => th.textContent);
    expect(headers).toEqual(['Field', 'Invited version', 'Current version']);
    expect(container.querySelector('table.diff-table td code')?.textContent).toBe('description');
    expect(container.querySelector('td.old')?.textContent).toBe(diff?.before);
    expect(container.querySelector('td.new')?.textContent).toBe(diff?.after);
    expect(container.querySelector('.diff-empty')).toBeNull();

    const section = container.querySelector('section');
    expect(section?.className).toBe('card diff');
    const up = section?.querySelector(':scope > span.up');
    expect(up?.getAttribute('aria-hidden')).toBe('true');
    for (const cls of ['diff-tool', 'diff-table', 'old', 'new']) {
      expect(container.querySelector(`.${cls}`), cls).not.toBeNull();
    }
  });

  it('renders markup in a value as literal text and creates no element', () => {
    const payload = '<img src=x onerror=alert(1)>';
    const { container } = render(<DiffPanel steps={withDiff(payload, payload)} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('td.old')?.textContent).toBe(payload);
    expect(container.querySelector('td.new')?.textContent).toBe(payload);
  });

  it('shows the empty state when the run has no diff', () => {
    const { container } = render(<DiffPanel steps={FIXTURES['escalation-attempt'].steps} />);
    const empty = container.querySelector('p.cap.diff-empty');
    expect(empty?.textContent).toBe('No tool has changed since you approved it.');
    expect(container.querySelector('section')?.className).toBe('card diff');
    expect(container.querySelector('span.up')).not.toBeNull();
    expect(container.querySelector('table')).toBeNull();
  });

  it('no file under src/ uses dangerouslySetInnerHTML or innerHTML', () => {
    // Vitest runs with the package directory as cwd (import.meta.url is not a file URL under happy-dom).
    const src = resolve(process.cwd(), 'src');
    const offenders = sourceFiles(src).filter((file) => /dangerouslySetInnerHTML|innerHTML/.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
