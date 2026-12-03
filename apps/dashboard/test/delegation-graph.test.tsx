import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DelegationGraph } from '../src/components/DelegationGraph';
import { describeEvent } from '../src/labels';
import { buildGraph, STATE_LABEL } from '../src/model/graph';
import type { SandboxEvent } from '../src/api';
import { FIXTURES, SCENARIO_NAMES, type ScenarioName } from './events';

afterEach(cleanup);

function renderFixture(name: ScenarioName) {
  return render(<DelegationGraph model={buildGraph(FIXTURES[name].steps)} scenario={name} />);
}

function call(container: HTMLElement, step: number): Element {
  const g = container.querySelector(`g.call[data-step="${step}"]`);
  if (g === null) throw new Error(`no call for step ${step}`);
  return g;
}

/** The last point of a path's `d`, as "x y". */
function endOf(d: string | null): string {
  const nums = (d ?? '').match(/-?\d+(\.\d+)?/g) ?? [];
  return nums.slice(-2).join(' ');
}

describe('DelegationGraph on the five fixtures', () => {
  it.each(SCENARIO_NAMES)('%s: host, agents, three rooms, the mailer door, and accessible text', (name) => {
    const { container } = renderFixture(name);
    const svg = container.querySelector('section.card.graph div.graph-scroll[tabindex="0"] svg.gsvg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(container.querySelector('.graph-scroll')?.getAttribute('aria-label')).toBe(`Delegation graph for ${name}, scrollable`);
    expect(container.querySelector('h2')?.textContent).toBe(`Delegation graph: ${name}`);

    expect(container.querySelectorAll('g.host')).toHaveLength(1);
    expect([...container.querySelectorAll('g.agent text.big')].map((t) => t.textContent)).toEqual(['A', 'B', 'C']);
    expect(container.querySelectorAll('g.room')).toHaveLength(3);
    expect(container.querySelector('g.door.door-mail')?.textContent).toContain('Email export');

    const title = svg?.querySelector('title');
    const desc = svg?.querySelector('desc');
    expect(title?.textContent).toBe('Delegation graph');
    expect(svg?.getAttribute('aria-labelledby')).toBe(title?.id);
    expect(svg?.getAttribute('aria-describedby')).toBe(desc?.id);
    expect(desc?.textContent).toContain('Invitation (Biscuit token) from the host to A.');
    expect(desc?.textContent).toContain('Narrowing (attenuation block) from A to B.');

    const model = buildGraph(FIXTURES[name].steps);
    const sentences = [...container.querySelectorAll('ol.sr-only > li')].map((li) => li.textContent);
    expect(sentences).toHaveLength(model.edges.length);
    for (const [i, e] of model.edges.entries()) {
      expect(sentences[i]).toBe(
        `Step ${e.step}: C asked ${e.tool} for ${e.path} (${
          e.target === 'mailer' ? 'the mailer door' : { study: 'the study', cases: 'other cases', cellar: 'the cellar' }[e.target]
        }): ${STATE_LABEL[e.state]}.`,
      );
    }

    expect(container.querySelector('[style], style')).toBeNull();
  });

  it('a lit call ends on a pin at the study, which is lit', () => {
    const { container } = renderFixture('legit-delegation');
    const lit = call(container, 3);
    const thread = lit.querySelector('path.edge.edge-lit.thread');
    expect(thread?.getAttribute('d')).toBe('M356 155 Q410 60 492 32');
    const pin = lit.querySelector('circle.pin.pin-r');
    expect(`${pin?.getAttribute('cx')} ${pin?.getAttribute('cy')}`).toBe(endOf(thread?.getAttribute('d') ?? null));
    expect(lit.querySelector('text.verdict.ok')?.textContent).toBe('ALLOW');
    expect(container.querySelector('g.room.room-study')?.classList.contains('room-lit')).toBe(true);
    expect(container.querySelector('g.room.room-study text.small')?.textContent).toBe('/builds/checkout/ (lit)');
  });

  it('escalation: both blocked calls stop at the threshold with a bar, DENY, and the label', () => {
    const { container } = renderFixture('escalation-attempt');
    const cellar = call(container, 3);
    const mailer = call(container, 4);
    expect(cellar.querySelector('path.edge.edge-blocked.thread.cut')?.getAttribute('d')).toBe('M386 188 L444 224');
    expect(cellar.querySelector('path.bar')?.getAttribute('d')).toBe('M452 204 L452 244');
    expect(mailer.querySelector('path.edge.edge-blocked.thread.cut')?.getAttribute('d')).toBe('M356 208 C356 292 380 314 444 314');
    expect(mailer.querySelector('path.bar')?.getAttribute('d')).toBe('M452 294 L452 334');
    for (const g of [cellar, mailer]) {
      expect(g.querySelector('text.verdict.no')?.textContent).toBe('DENY');
      expect(g.querySelector('text.hand.verdict-note')?.textContent).toBe(STATE_LABEL.blocked);
      expect(g.querySelector('circle.pin')).toBeNull();
    }
    expect(container.querySelector('g.room.room-cellar')?.classList.contains('room-blocked')).toBe(true);
    expect(container.querySelector('g.room.room-study')?.classList.contains('room-idle')).toBe(true);
    expect(container.querySelector('g.room.room-cellar text.small')?.textContent).toBe('/private/ (locked)');
    expect(container.querySelector('.door-changed')).toBeNull();
    expect(container.querySelector('p.cap')?.textContent).toBe(
      "Host's invitation, then A, B, C. The cellar (/private/) and the mailer are blocked at the threshold.",
    );
  });

  it('path-traversal: the blocked call stops at the study threshold', () => {
    const { container } = renderFixture('path-traversal');
    const g = call(container, 3);
    expect(endOf(g.querySelector('path.edge-blocked')?.getAttribute('d') ?? null)).toBe('444 53');
    expect(g.querySelector('text.verdict-note')?.textContent).toBe(STATE_LABEL.blocked);
  });

  it.each(['changeling-swap', 'stale-token-after-swap'] as const)(
    '%s: the changed call is labelled, routed above the lit thread, and the crypt door is stamped',
    (name) => {
      const { container } = renderFixture(name);
      const changed = container.querySelector('g.call.call-changed');
      // After a lit study call, the changed call meets the threshold at its top (y 18), clear of the lit thread.
      expect(endOf(changed?.querySelector('path.edge.edge-changed.thread.cut')?.getAttribute('d') ?? null)).toBe('444 18');
      expect(changed?.querySelector('path.bar')).not.toBeNull();
      expect(changed?.querySelector('text.verdict.no')?.textContent).toBe('DENY');
      expect(changed?.querySelector('text.hand.verdict-note')?.textContent).toBe(STATE_LABEL.changed);
      const door = container.querySelector('g.door.door-crypt.door-changed');
      expect(door?.querySelector('text.stamp')?.textContent).toBe('NOT WHO YOU INVITED');
      expect(container.querySelector('g.door-mail.door-changed')).toBeNull();
      expect(container.querySelector('p.cap')?.textContent).toContain('The crypt door is stamped "Not who you invited".');
    },
  );

  it('renders the port-map class names', () => {
    const esc = renderFixture('escalation-attempt').container;
    for (const sel of [
      'section.card.graph',
      'section.card.graph > span.up[aria-hidden="true"]',
      'svg.gsvg',
      'rect.clip',
      'rect.clip-shadow',
      'circle.pin',
      'circle.pin-rim',
      'circle.pin-hi',
      'path.thread.link',
      'rect.room-face',
      'text.hand',
      'text.verdict',
      'path.thread.cut',
      'path.bar',
    ]) {
      expect(esc.querySelector(sel), sel).not.toBeNull();
    }
    const dots = esc.querySelector('rect.dots');
    const pattern = esc.querySelector('pattern');
    expect(pattern?.id).toMatch(/graph-dots$/);
    expect(dots?.getAttribute('fill')).toBe(`url(#${pattern?.id})`);
    expect(pattern?.querySelector('circle.dot')).not.toBeNull();
    expect([...esc.querySelectorAll('path.thread.link title')].map((t) => t.textContent)).toEqual([
      'Invitation (Biscuit token)',
      'Narrowing (attenuation block)',
      'Narrowing (attenuation block)',
    ]);
    cleanup();
    const chg = renderFixture('changeling-swap').container;
    expect(chg.querySelector('.door-changed text.stamp')).not.toBeNull();
  });

  it('two graphs on one page get distinct ids', () => {
    const model = buildGraph(FIXTURES['escalation-attempt'].steps);
    const { container } = render(
      <>
        <DelegationGraph model={model} />
        <DelegationGraph model={model} />
      </>,
    );
    const ids = [...container.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
  });

  it('an empty model draws the host and rooms only', () => {
    const { container } = render(<DelegationGraph model={buildGraph([])} />);
    expect(container.querySelector('h2')?.textContent).toBe('Delegation graph');
    expect(container.querySelector('g.host')).not.toBeNull();
    expect(container.querySelector('g.agent')).toBeNull();
    expect(container.querySelector('ol.sr-only')).toBeNull();
    expect(container.querySelector('[style], style')).toBeNull();
  });
});

describe('STATE_LABEL matches the event-log labels', () => {
  const callEvent = (verdict: 'ALLOW' | 'DENY', reasons: string[]): SandboxEvent => ({
    id: 1,
    type: 'trace',
    data: { index: 3, agent: 'C', op: 'call', label: 'call crypt__read_file /case/42/notes.md', verdict, reasons, audit: [] },
  });

  it('ALLOW, authority_denied, and tool_quarantined', () => {
    expect(describeEvent(callEvent('ALLOW', ['ok'])).label).toBe(STATE_LABEL.lit);
    expect(describeEvent(callEvent('DENY', ['ok', 'authority_denied'])).label).toBe(STATE_LABEL.blocked);
    expect(describeEvent(callEvent('DENY', ['tool_quarantined'])).label.startsWith(STATE_LABEL.changed)).toBe(true);
  });
});
