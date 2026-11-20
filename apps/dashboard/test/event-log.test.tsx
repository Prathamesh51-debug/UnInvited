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

describe('EventLog', () => {
  it('is a polite live log', () => {
    render(<EventLog events={[]} />);
    const log = screen.getByRole('log');
    expect(log.getAttribute('aria-live')).toBe('polite');
  });

  it('renders labels with reason codes in order', () => {
    const { container } = render(<EventLog events={[denied, changed]} />);
    const items = container.querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('UnInvited (denied)');
    expect(items[0]?.textContent).toContain('authority_denied');
    expect(items[1]?.textContent).toContain('Not who you invited (fingerprint changed)');
    expect(items[1]?.textContent).toContain('tool_changed');
  });

  it('drops an event id it has already seen', () => {
    const { container } = render(<EventLog events={[denied, denied, changed]} />);
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });

  it('renders no style attributes', () => {
    const { container } = render(<EventLog events={[denied, changed]} />);
    expect(container.querySelector('[style]')).toBeNull();
  });
});
