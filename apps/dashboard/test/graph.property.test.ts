import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import type { AgentId, TraceStep } from '@uninvited/scenarios/trace';
import { buildGraph } from '../src/model/graph';
import { roomOf } from '../src/model/rooms';

const agentArb = fc.constantFrom<AgentId>('A', 'B', 'C');
const reasonArb = fc.oneof(
  fc.constantFrom('ok', 'authority_denied', 'resource_invalid', 'tool_changed', 'tool_quarantined', 'identity_mismatch', 'unmapped_tool'),
  fc.string({ maxLength: 12 }),
);
const toolArb = fc.oneof(
  fc.constantFrom('crypt__read_file', 'mail__send_export', 'mail__', 'crypt__', 'other__tool', 'read_file'),
  fc.string({ maxLength: 16 }),
);
const segmentArb = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$/),
  fc.constantFrom('..', '.', '', '%2F', '%2f', '%5C', '%252F', '%2e%2e', '\\', '\u0000', '\t', '. ', 'hr', 'case', '42', '420'),
);
const pathArb = fc.oneof(
  fc.array(segmentArb, { maxLength: 6 }).map((segs) => `/${segs.join('/')}`),
  fc.tuple(fc.constantFrom('/hr/', '/case/42/', '/case/42', '/case/420/', '/hr', '/case/', 'hr/', '\\hr\\', '/HR/'), fc.array(segmentArb, { maxLength: 4 })).map(
    ([prefix, segs]) => prefix + segs.join('/'),
  ),
  fc.string({ maxLength: 24 }),
);

const callArb: fc.Arbitrary<TraceStep> = fc
  .record({
    index: fc.nat({ max: 50 }),
    agent: agentArb,
    verdict: fc.option(fc.constantFrom<'ALLOW' | 'DENY'>('ALLOW', 'DENY'), { nil: undefined }),
    reasons: fc.array(reasonArb, { maxLength: 3 }),
    call: fc.option(fc.record({ tool: toolArb, path: pathArb }), { nil: undefined }),
  })
  .map(({ index, agent, verdict, reasons, call }) => {
    const step: TraceStep = { index, agent, op: 'call', label: 'call', reasons, audit: [] };
    if (verdict !== undefined) step.verdict = verdict;
    if (call !== undefined) step.call = call;
    return step;
  });

const otherArb: fc.Arbitrary<TraceStep> = fc
  .record({
    index: fc.nat({ max: 50 }),
    op: fc.constantFrom<TraceStep['op']>('invite', 'narrow', 'swap_token', 'change_tool', 'approve'),
    agent: fc.option(agentArb, { nil: undefined }),
    from: fc.option(agentArb, { nil: undefined }),
    delegatedTo: fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }),
  })
  .map(({ index, op, agent, from, delegatedTo }) => {
    const step: TraceStep = { index, op, label: op, reasons: [], audit: [] };
    if (agent !== undefined) step.agent = agent;
    if (from !== undefined) step.from = from;
    if (op === 'narrow' || op === 'invite') step.chain = { blocks: delegatedTo.length + 1, delegatedTo };
    return step;
  });

const stepsArb = fc.array(fc.oneof(callArb, otherArb), { maxLength: 20 });

describe('graph model properties', () => {
  // Feature: dashboard-visuals, Property 1: Call edges mirror call verdicts
  it('Property 1: one edge per call step with a verdict, ALLOW lit and DENY blocked or changed, input untouched', () => {
    fc.assert(
      fc.property(stepsArb, (steps) => {
        const before = structuredClone(steps);
        const graph = buildGraph(steps);
        expect(steps).toEqual(before);

        const calls = steps.filter((s) => s.op === 'call' && s.verdict !== undefined && s.call !== undefined);
        expect(graph.edges).toHaveLength(calls.length);
        calls.forEach((s, i) => {
          const edge = graph.edges[i];
          expect(edge?.step).toBe(s.index);
          expect(edge?.tool).toBe(s.call?.tool);
          expect(edge?.path).toBe(s.call?.path);
          if (s.verdict === 'ALLOW') expect(edge?.state).toBe('lit');
          else expect(['blocked', 'changed']).toContain(edge?.state);
        });
      }),
    );
  });

  // Feature: dashboard-visuals, Property 2: Graph building is monotonic over prefixes
  it('Property 2: a prefix of the steps gives a prefix of the agents and edges', () => {
    fc.assert(
      fc.property(stepsArb, fc.nat({ max: 20 }), (steps, cut) => {
        const k = Math.min(cut, steps.length);
        const full = buildGraph(steps);
        const part = buildGraph(steps.slice(0, k));

        expect(full.agents.slice(0, part.agents.length).map((a) => a.id)).toEqual(part.agents.map((a) => a.id));
        expect(full.edges.slice(0, part.edges.length)).toEqual(part.edges);

        const named = new Set(
          steps
            .slice(0, k)
            .filter((s) => s.op === 'invite' || s.op === 'narrow' || s.op === 'swap_token')
            .map((s) => s.agent),
        );
        for (const a of part.agents) expect(named.has(a.id)).toBe(true);
      }),
    );
  });

  // Feature: dashboard-visuals, Property 3: Room assignment follows the path prefix
  it('Property 3: /hr/ is the cellar, /case/42/ the study, else other cases; mail__ tools target the mailer', () => {
    fc.assert(
      fc.property(pathArb, toolArb, agentArb, (path, tool, agent) => {
        const room = roomOf(path);
        expect(room === 'cellar').toBe(path.startsWith('/hr/'));
        expect(room === 'study').toBe(path.startsWith('/case/42/'));
        expect(room === 'cases').toBe(!path.startsWith('/hr/') && !path.startsWith('/case/42/'));

        const step: TraceStep = { index: 0, agent, op: 'call', label: 'call', verdict: 'DENY', reasons: [], audit: [], call: { tool, path } };
        const edge = buildGraph([step]).edges[0];
        expect(edge?.target).toBe(tool.startsWith('mail__') ? 'mailer' : room);
      }),
    );
  });
});
