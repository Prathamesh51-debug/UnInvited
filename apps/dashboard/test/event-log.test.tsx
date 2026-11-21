import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SandboxEvent } from '../src/api';
import { EventLog } from '../src/components/EventLog';

afterEach(cleanup);

const denied: SandboxEvent = {
  id: 1,
  type: 'audit',
  data: {
    agent: 'agent-c',
    event: { kind: 'call', tool: 'crypt__read_file', verdict: 'DENY', reasons: ['authority_denied'] },
  } as never,
};
const changed: SandboxEvent = {
  id: 2,
  type: 'audit',
  data: {
    agent: 'agent-a',
    event: { kind: 'call', tool: 'crypt__read_file', verdict: 'DENY', reasons: ['tool_changed'] },
  } as never,
};
const allowedStep: SandboxEvent = {
  id: 3,
  type: 'trace',
  data: {
    index: 3,
    agent: 'C',
    op: 'call',
    label: 'call crypt__read_file /case/42/notes.md',
    verdict: 'ALLOW',
    reasons: [],
    audit: [],
    chain: { blocks: 3, delegatedTo: ['agent-b', 'agent-c'] },
  },
};
const narrowStep: SandboxEvent = {
  id: 4,
  type: 'trace',
  data: { index: 2, agent: 'B', op: 'narrow', label: 'narrow for C', reasons: [], audit: [] },
};
const started: SandboxEvent = { id: 5, type: 'run_started', data: { scenario: 'escalation-attempt', title: 'Escalation' } };

describe('EventLog', () => {
  it('is a polite live log that is not a list element and wraps the list', () => {
    const { container } = render(<EventLog events={[denied]} />);
    const log = screen.getByRole('log');
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(log.getAttribute('aria-label')).toBe('Event log');
    expect(['OL', 'UL', 'LI']).not.toContain(log.tagName);
    expect(container.querySelector('[role="log"] > ol.evs')).not.toBeNull();
    expect(container.querySelector('ol[role], ul[role]')).toBeNull();
  });

  it('renders labels with reason codes in order', () => {
    const { container } = render(<EventLog events={[denied, changed]} />);
    const items = container.querySelectorAll('.event-log li');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('DENY (UnInvited (denied))');
    expect(items[0]?.querySelector('code')?.textContent).toBe('[authority_denied]');
    expect(items[1]?.textContent).toContain('Not who you invited (fingerprint changed)');
    expect(items[1]?.querySelector('code')?.textContent).toBe('[tool_changed]');
  });

  it('shows both labels, a reason code, and the chain line on an ALLOW step', () => {
    const { container } = render(<EventLog events={[allowedStep]} />);
    const li = container.querySelector('li.event');
    expect(li?.querySelector('span.n')?.textContent).toBe('#3');
    expect(li?.querySelector('b.v')?.textContent).toBe('ALLOW');
    expect(li?.querySelector('span.event-label')?.textContent).toBe('Allowed');
    expect(li?.querySelector('code')?.textContent).toBe('[allow]');
    expect(li?.querySelector('span.chain')?.textContent).toBe(
      'Invitation (Biscuit token): 3 blocks, delegated to agent-b, agent-c',
    );
    expect(li?.textContent).toBe(
      '#3 C call crypt__read_file /case/42/notes.md: ALLOW (Allowed) [allow] Invitation (Biscuit token): 3 blocks, delegated to agent-b, agent-c',
    );
  });

  it('every verdict line carries a reason code', () => {
    const { container } = render(<EventLog events={[denied, changed, allowedStep]} />);
    for (const li of container.querySelectorAll('li')) {
      expect(li.querySelector('b.v')).not.toBeNull();
      expect(li.querySelector('code')?.textContent).toMatch(/^\[.+\]$/);
    }
  });

  it('drops an event id it has already seen', () => {
    const { container } = render(<EventLog events={[denied, denied, changed, changed]} />);
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });

  it('uses the port-map class names', () => {
    const { container } = render(<EventLog events={[allowedStep, denied, changed, narrowStep, started]} />);
    expect(container.querySelector('section.card.log')).not.toBeNull();
    expect(container.querySelector('section.card.log > span.up')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('section.card.log > h2')?.textContent).toBe('Event log');
    expect(container.querySelector('div.event-log > ol.evs')).not.toBeNull();
    expect(container.querySelectorAll('li.event')).toHaveLength(5);
    expect(container.querySelectorAll('li.event-allow')).toHaveLength(1);
    expect(container.querySelectorAll('li.event-deny')).toHaveLength(1);
    expect(container.querySelectorAll('li.event-changed')).toHaveLength(1);
    expect(container.querySelectorAll('li.event-info')).toHaveLength(2);
    expect(container.querySelectorAll('span.n')).toHaveLength(2);
    expect(container.querySelectorAll('b.v')).toHaveLength(3);
    // The three verdict lines carry a label; the narrow and run-started subjects already name the event.
    expect(container.querySelectorAll('span.event-label')).toHaveLength(3);
    const info = container.querySelectorAll('li.event-info');
    expect(info[0]?.querySelector('span.n')?.textContent).toBe('#2');
    expect(info[0]?.querySelector('b.v')).toBeNull();
    expect(info[0]?.textContent).toBe('#2 B narrow for C');
    expect(info[1]?.textContent).toBe('Run started: Escalation');
  });

  it('keeps the label on an info line whose subject does not name it', () => {
    const swap: SandboxEvent = {
      id: 9,
      type: 'trace',
      data: { index: 7, agent: 'C', op: 'swap_token', label: "presents B's invitation", reasons: [], audit: [] },
    };
    const reset: SandboxEvent = { id: 10, type: 'reset', data: null };
    const { container } = render(<EventLog events={[swap, reset]} />);
    const [first, second] = container.querySelectorAll('li.event-info');
    expect(first?.querySelector('span.event-label')?.textContent).toBe('swap_token');
    expect(first?.textContent).toBe("#7 swap_token C presents B's invitation");
    expect(second?.textContent).toBe('Sandbox reset');
  });

  it('renders no style attributes', () => {
    const { container } = render(<EventLog events={[denied, changed, allowedStep, narrowStep]} />);
    expect(container.querySelector('[style]')).toBeNull();
  });
});
