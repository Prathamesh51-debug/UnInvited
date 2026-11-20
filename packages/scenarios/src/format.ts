import type { ScenarioTrace, TraceStep } from './trace.js';

function stepLine(s: TraceStep): string {
  const parts = [`#${s.index}`];
  if (s.agent !== undefined) parts.push(s.agent);
  parts.push(s.label);
  if (s.verdict !== undefined) parts.push(s.verdict);
  const reasons = s.reasons.filter((r) => r !== 'ok');
  if (s.verdict === 'DENY' && reasons.length > 0) parts.push(reasons.join(','));
  else if (s.verdict === 'ALLOW') parts.push('ok');
  let line = parts.join(' ');
  if (s.chain !== undefined) {
    line += `  chain: ${s.chain.blocks} blocks [${s.chain.delegatedTo.join(', ')}]`;
  }
  return line;
}

/** One line per step; denial text and diff fields are indented below. Never contains token text. */
export function formatTrace(t: ScenarioTrace): string[] {
  const out: string[] = [];
  for (const s of t.steps) {
    out.push(stepLine(s));
    if (s.denial !== undefined) out.push(`    ${s.denial}`);
    for (const a of s.audit) {
      for (const d of a.diff ?? []) out.push(`    diff ${d.field}: changed`);
    }
  }
  out.push(`${t.scenario}: ${t.allowed} allowed, ${t.denied} denied`);
  return out;
}
