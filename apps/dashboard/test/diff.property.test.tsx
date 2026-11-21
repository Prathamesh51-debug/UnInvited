import { cleanup, render } from '@testing-library/react';
import type { TraceStep } from '@uninvited/scenarios/trace';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { DiffPanel } from '../src/components/DiffPanel';

afterEach(cleanup);

function withDiff(before: string, after: string): TraceStep[] {
  return [
    {
      index: 0,
      op: 'call',
      label: 'call crypt__read_file /case/42/notes.md',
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

function elementCount(steps: TraceStep[]): number {
  const { container } = render(<DiffPanel steps={steps} />);
  const count = container.querySelectorAll('*').length;
  cleanup();
  return count;
}

// Markup-heavy strings: HTML fragments, entities, quotes, and plain text mixed together.
const markupPiece = fc.constantFrom(
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '<b>',
  '</td></tr></table>',
  '<svg onload=alert(1)>',
  '&lt;',
  '&amp;',
  '"',
  "'",
  '<',
  '>',
  '&',
  '<!--',
  '-->',
);
const hostile = fc.oneof(
  fc.string(),
  fc.array(fc.oneof(markupPiece, fc.string({ maxLength: 5 })), { maxLength: 8 }).map((parts) => parts.join('')),
);

describe('DiffPanel properties', () => {
  // Feature: dashboard-visuals, Property 4: Diff values render as inert text
  it('Property 4: Diff values render as inert text', () => {
    // **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5**
    const baseline = elementCount(withDiff('old', 'new'));
    fc.assert(
      fc.property(hostile, hostile, (before, after) => {
        try {
          const { container } = render(<DiffPanel steps={withDiff(before, after)} />);
          expect(container.querySelectorAll('*').length).toBe(baseline);
          expect(container.querySelector('td.old')?.textContent).toBe(before);
          expect(container.querySelector('td.new')?.textContent).toBe(after);
          const text = container.textContent ?? '';
          expect(text).toContain(before);
          expect(text).toContain(after);
        } finally {
          cleanup();
        }
      }),
    );
  });
});
