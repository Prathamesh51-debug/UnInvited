import { cleanup, render } from '@testing-library/react';
import type { TraceStep } from '@uninvited/scenarios/trace';
import { afterEach, describe, expect, it } from 'vitest';
import { TokenInspector } from '../src/components/TokenInspector';
import { blockFacts, inspectAgents } from '../src/model/inspect';
import { FIXTURES } from './events';

afterEach(cleanup);

const escalation = FIXTURES['escalation-attempt'].steps;

function cAgent(container: HTMLElement): HTMLDetailsElement {
  const all = [...container.querySelectorAll<HTMLDetailsElement>('details.inspector-agent')];
  const c = all.find((d) => d.querySelector('summary h3')?.textContent?.includes('for C,'));
  if (c === undefined) throw new Error('no details for agent C');
  return c;
}

function blockTexts(details: HTMLElement): string[] {
  return [...details.querySelectorAll('li.inspector-block')].map((li) => li.textContent ?? '');
}

describe('inspectAgents', () => {
  it('keeps the latest chain per agent, in order of first appearance', () => {
    const agents = inspectAgents(escalation);
    expect(agents.map((a) => a.agent)).toEqual(['A', 'B', 'C']);
    expect(agents.map((a) => a.blocks)).toEqual([1, 2, 3]);
    expect(agents[2]?.perBlock).toHaveLength(3);
    expect(agents[2]?.delegatedTo).toEqual(['agent-b', 'agent-c']);
  });

  it('keeps counts and labels when perBlock is absent', () => {
    const step: TraceStep = {
      index: 0,
      agent: 'C',
      op: 'narrow',
      label: 'B narrows to C',
      reasons: [],
      audit: [],
      chain: { blocks: 3, delegatedTo: ['agent-b', 'agent-c'] },
    };
    expect(inspectAgents([step])).toEqual([{ agent: 'C', blocks: 3, delegatedTo: ['agent-b', 'agent-c'] }]);
  });
});

describe('blockFacts', () => {
  it('reads "unchanged" for absent tools, prefixes, and expiry', () => {
    const rows = blockFacts({ index: 1, kind: 'narrowing', delegatedTo: 'agent-b', sessionBound: false, boundTools: [] });
    expect(rows.find((r) => r.key === 'tools')?.text).toBe('unchanged');
    expect(rows.find((r) => r.key === 'rooms')?.text).toBe('unchanged');
    expect(rows.find((r) => r.key === 'expires')?.text).toBe('unchanged');
    expect(rows.find((r) => r.key === 'session')?.text).toBe('no');
    expect(rows.find((r) => r.key === 'bound')?.text).toBe('none');
  });
});

describe('TokenInspector', () => {
  it("shows C's three blocks with the pinned facts", () => {
    const { container } = render(<TokenInspector steps={escalation} />);
    const c = cAgent(container);
    expect(c.querySelector('summary h3')?.textContent).toBe('Invitation (Biscuit token) for C, 3 blocks');
    const [b0, b1, b2, ...rest] = blockTexts(c);
    expect(rest).toEqual([]);

    expect(b0).toContain("Block 0: Invitation (Biscuit token), the host's invitation (root token)");
    expect(b0).toContain('Tools: crypt__read_file, mail__send_export');
    expect(b0).toContain('Rooms: /builds/checkout/ (the study), /private/ (the cellar)');
    expect(b0).toContain('Expires in 1 hour');
    expect(b0).toContain('Session-bound: no');
    expect(b0).toContain('Fingerprint-bound tools: none');

    expect(b1).toContain('Block 1: Narrowing (attenuation block), delegated to agent-b');
    expect(b1).toContain('Tools: unchanged');
    expect(b1).toContain('Rooms: /builds/checkout/ (the study)');
    expect(b1).toContain('Expires: unchanged');
    expect(b1).toContain('Session-bound: no');

    expect(b2).toContain('Block 2: Narrowing (attenuation block), delegated to agent-c');
    expect(b2).toContain('Tool: crypt__read_file');
    expect(b2).toContain('Rooms: unchanged');
    expect(b2).toContain('Expires: unchanged');
    expect(b2).toContain('Session-bound: yes');
  });

  it('shows the fingerprint-bound tool in the stale-token fixture', () => {
    const { container } = render(<TokenInspector steps={FIXTURES['stale-token-after-swap'].steps} />);
    const [b0] = blockTexts(cAgent(container));
    expect(b0).toContain('Fingerprint-bound tools: crypt__read_file');
  });

  it('falls back to the block count and labels without perBlock', () => {
    const step: TraceStep = {
      index: 2,
      agent: 'C',
      op: 'narrow',
      label: 'B narrows to C',
      reasons: [],
      audit: [],
      chain: { blocks: 3, delegatedTo: ['agent-b', 'agent-c'] },
    };
    const { container } = render(<TokenInspector steps={[step]} />);
    expect(container.querySelector('summary h3')?.textContent).toBe('Invitation (Biscuit token) for C, 3 blocks');
    expect(container.querySelector('li.inspector-block')).toBeNull();
    expect(container.textContent).toContain('agent-b, agent-c');
  });

  it('renders the port-map classes, opens only the last agent, and has no style props', () => {
    const { container } = render(<TokenInspector steps={escalation} />);
    expect(container.querySelector('section.card.inspector')).not.toBeNull();
    expect(container.querySelector('section.card.inspector > span.up')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('section.card.inspector > h2')?.textContent).toBe('Token inspector');
    expect(container.querySelector('details.inspector-agent > summary > h3')).not.toBeNull();
    expect(container.querySelector('ol.blocks > li.inspector-block')).not.toBeNull();
    expect(container.querySelectorAll('li.inspector-block h4 > span.seal')).toHaveLength(1 + 2 + 3);
    expect(container.querySelector('li.inspector-block > ul > li > code')).not.toBeNull();
    expect(container.querySelector('p.cap')?.textContent).toBe('No token text is shown.');

    const details = [...container.querySelectorAll<HTMLDetailsElement>('details.inspector-agent')];
    expect(details).toHaveLength(3);
    expect(details.map((d) => d.open)).toEqual([false, false, true]);
    expect(details[2]).toBe(cAgent(container));
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('shows no token-like or session-like text for any fixture', () => {
    for (const trace of Object.values(FIXTURES)) {
      const { container, unmount } = render(<TokenInspector steps={trace.steps} />);
      const text = container.textContent ?? '';
      expect(text).not.toMatch(/[A-Za-z0-9_-]{40,}/);
      expect(text).not.toMatch(/\b[0-9a-f]{8}-[ABC]\b/);
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(text).not.toMatch(/ed25519\/|sha256/i);
      unmount();
    }
  });
});
