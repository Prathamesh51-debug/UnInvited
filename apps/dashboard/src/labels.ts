import type { ChainSummary } from '@uninvited/scenarios/trace';
import type { SandboxEvent } from './api';

export type Tone = 'allow' | 'deny' | 'changed' | 'info';

const IDENTITY_REASONS = new Set(['tool_changed', 'tool_quarantined', 'identity_mismatch']);

export function chainLine(chain: ChainSummary): string {
  const to = chain.delegatedTo.length > 0 ? `, delegated to ${chain.delegatedTo.join(', ')}` : '';
  return `Invitation (Biscuit token): ${chain.blocks} blocks${to}`;
}

function verdictLabel(verdict: 'ALLOW' | 'DENY', reasons: string[]): { label: string; tone: Tone } {
  if (verdict === 'ALLOW') return { label: 'Allowed', tone: 'allow' };
  if (reasons.some((r) => IDENTITY_REASONS.has(r))) {
    return { label: 'Not who you invited (fingerprint changed)', tone: 'changed' };
  }
  return { label: 'UnInvited (denied)', tone: 'deny' };
}

export function describeEvent(e: SandboxEvent): { key: string; label: string; tone: string; text: string } {
  const key = String(e.id);
  switch (e.type) {
    case 'run_started':
      return { key, label: 'Run started', tone: 'info', text: `Run started: ${e.data.title ?? e.data.scenario}` };
    case 'run_finished': {
      const counts =
        e.data.allowed !== undefined && e.data.denied !== undefined
          ? ` (${e.data.allowed} allowed, ${e.data.denied} denied)`
          : '';
      return { key, label: 'Run finished', tone: 'info', text: `Run finished${counts}` };
    }
    case 'reset':
      return { key, label: 'Reset', tone: 'info', text: 'Sandbox reset' };
    case 'trace': {
      const s = e.data;
      const who = s.agent ? `${s.agent} ` : '';
      if (!s.verdict) {
        return { key, label: s.op, tone: 'info', text: `#${s.index} ${who}${s.label}` };
      }
      const { label, tone } = verdictLabel(s.verdict, s.reasons);
      const reasons = s.reasons.length > 0 ? s.reasons.join(', ') : s.verdict.toLowerCase();
      const chain = s.chain ? `  ${chainLine(s.chain)}` : '';
      return { key, label, tone, text: `#${s.index} ${who}${s.label}: ${label} [${reasons}]${chain}` };
    }
    case 'audit': {
      const { agent, event: a } = e.data;
      const verdict = a.verdict ?? a.authority?.verdict;
      const reasons = a.reasons.length > 0 ? a.reasons : a.authority ? [a.authority.reason] : [];
      const codes = reasons.length > 0 ? reasons.join(', ') : a.kind;
      if (!verdict) return { key, label: a.kind, tone: 'info', text: `${agent} ${a.kind} [${codes}]` };
      const { label, tone } = verdictLabel(verdict, reasons);
      return { key, label, tone, text: `${agent} ${a.kind}${a.tool ? ` ${a.tool}` : ''}: ${label} [${codes}]` };
    }
  }
}
