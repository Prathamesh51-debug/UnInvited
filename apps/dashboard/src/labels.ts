import type { ChainSummary } from '@uninvited/scenarios/trace';
import type { SandboxEvent } from './api';

export type Tone = 'allow' | 'deny' | 'changed' | 'info';

const IDENTITY_REASONS = new Set(['tool_changed', 'tool_quarantined', 'identity_mismatch']);

export function chainLine(chain: ChainSummary): string {
  const to = chain.delegatedTo.length > 0 ? `, delegated to ${chain.delegatedTo.join(', ')}` : '';
  return `Invitation (Biscuit token): ${chain.blocks} blocks${to}`;
}

/** Denied-call labels by reason code. A code with no entry here uses the generic denied label. */
export const REASON_LABELS: Record<string, string> = {
  authority_denied: 'UnInvited (denied)',
  budget_exhausted: 'UnInvited (call budget used up)',
};

function verdictLabel(verdict: 'ALLOW' | 'DENY', reasons: string[]): { label: string; tone: Tone } {
  if (verdict === 'ALLOW') return { label: 'Allowed', tone: 'allow' };
  if (reasons.some((r) => IDENTITY_REASONS.has(r))) {
    return { label: 'Not who you invited (fingerprint changed)', tone: 'changed' };
  }
  const specific = reasons.find((r) => r !== 'authority_denied' && r in REASON_LABELS);
  return { label: (specific && REASON_LABELS[specific]) || REASON_LABELS['authority_denied']!, tone: 'deny' };
}

/**
 * The pieces of an event line that `EventLog` renders as separate spans (port map rows E2 to E4).
 * `n` is the step number ("#3") on trace steps; `subject` is the line without the number, verdict,
 * label, reason codes, and chain; `reasons` is never empty when `verdict` is set.
 */
export interface EventParts {
  n?: string;
  subject: string;
  verdict?: 'ALLOW' | 'DENY';
  reasons: string[];
  chain?: string;
}

export interface EventDescription {
  key: string;
  label: string;
  tone: string;
  text: string;
  parts: EventParts;
}

export function describeEvent(e: SandboxEvent): EventDescription {
  const key = String(e.id);
  switch (e.type) {
    case 'run_started': {
      const text = `Run started: ${e.data.title ?? e.data.scenario}`;
      return { key, label: 'Run started', tone: 'info', text, parts: { subject: text, reasons: [] } };
    }
    case 'run_finished': {
      const counts =
        e.data.allowed !== undefined && e.data.denied !== undefined
          ? ` (${e.data.allowed} allowed, ${e.data.denied} denied)`
          : '';
      const text = `Run finished${counts}`;
      return { key, label: 'Run finished', tone: 'info', text, parts: { subject: text, reasons: [] } };
    }
    case 'reset':
      return { key, label: 'Reset', tone: 'info', text: 'Sandbox reset', parts: { subject: 'Sandbox reset', reasons: [] } };
    case 'trace': {
      const s = e.data;
      const who = s.agent ? `${s.agent} ` : '';
      const n = `#${s.index}`;
      const subject = `${who}${s.label}`;
      if (!s.verdict) {
        return { key, label: s.op, tone: 'info', text: `${n} ${subject}`, parts: { n, subject, reasons: [] } };
      }
      const { label, tone } = verdictLabel(s.verdict, s.reasons);
      const codes = s.reasons.length > 0 ? s.reasons : [s.verdict.toLowerCase()];
      const chain = s.chain ? chainLine(s.chain) : undefined;
      const text = `${n} ${subject}: ${label} [${codes.join(', ')}]${chain ? `  ${chain}` : ''}`;
      const parts: EventParts = { n, subject, verdict: s.verdict, reasons: codes };
      if (chain) parts.chain = chain;
      return { key, label, tone, text, parts };
    }
    case 'audit': {
      const { agent, event: a } = e.data;
      const verdict = a.verdict ?? a.authority?.verdict;
      const reasons = a.reasons.length > 0 ? a.reasons : a.authority ? [a.authority.reason] : [];
      const codes = reasons.length > 0 ? reasons : [a.kind];
      if (!verdict) {
        const subject = `${agent} ${a.kind}`;
        return {
          key,
          label: a.kind,
          tone: 'info',
          text: `${subject} [${codes.join(', ')}]`,
          parts: { subject, reasons: codes },
        };
      }
      const { label, tone } = verdictLabel(verdict, reasons);
      const subject = `${agent} ${a.kind}${a.tool ? ` ${a.tool}` : ''}`;
      return {
        key,
        label,
        tone,
        text: `${subject}: ${label} [${codes.join(', ')}]`,
        parts: { subject, verdict, reasons: codes },
      };
    }
  }
}
