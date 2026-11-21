import type { AgentId, BlockView, TraceStep } from '@uninvited/scenarios/trace';
import { ROOM_LABEL, roomOf } from './rooms';

/** One agent's latest invitation in the run. `perBlock` is absent when the server sent only counts. */
export interface InspectedAgent {
  agent: AgentId;
  blocks: number;
  delegatedTo: string[];
  perBlock?: BlockView[];
}

/** One code value in a fact row, with an optional room name shown after it. */
export interface FactValue {
  code: string;
  room?: string;
}

/**
 * One fact row of a block card. `values` render as `code` items; `text` is plain text after the
 * label (for example "unchanged", "yes", "none", or "in 1 hour").
 */
export interface FactRow {
  key: 'tools' | 'rooms' | 'expires' | 'session' | 'bound';
  label: string;
  values: FactValue[];
  text?: string;
}

/** Per agent, in order of first appearance, the latest `chain` seen in the run. Pure. */
export function inspectAgents(steps: readonly TraceStep[]): InspectedAgent[] {
  const order: AgentId[] = [];
  const latest = new Map<AgentId, InspectedAgent>();
  for (const step of steps) {
    if (step.agent === undefined || step.chain === undefined) continue;
    if (!latest.has(step.agent)) order.push(step.agent);
    const { blocks, delegatedTo, perBlock } = step.chain;
    const entry: InspectedAgent = { agent: step.agent, blocks, delegatedTo: [...delegatedTo] };
    if (perBlock !== undefined) entry.perBlock = perBlock.map((b) => ({ ...b }));
    latest.set(step.agent, entry);
  }
  return order.map((a) => latest.get(a) as InspectedAgent);
}

const UNCHANGED = 'unchanged';

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** A duration in words: 3600 is "in 1 hour", 90 is "in 90 seconds". */
export function expiryText(seconds: number): string {
  if (seconds > 0 && seconds % 3600 === 0) return `in ${plural(seconds / 3600, 'hour')}`;
  if (seconds > 0 && seconds % 60 === 0) return `in ${plural(seconds / 60, 'minute')}`;
  return `in ${plural(seconds, 'second')}`;
}

/**
 * The fact rows of one block: tools, rooms (each prefix with its room name), expiry, session-bound,
 * and fingerprint-bound tools. An absent `tools`, `prefixes`, or expiry reads "unchanged". Reads
 * only `BlockView` fields, so no token, session, or fingerprint text can appear.
 */
export function blockFacts(block: BlockView): FactRow[] {
  const tools = block.tools;
  const prefixes = block.prefixes;
  return [
    tools === undefined
      ? { key: 'tools', label: 'Tools', values: [], text: UNCHANGED }
      : tools.length === 0
        ? { key: 'tools', label: 'Tools', values: [], text: 'none' }
        : { key: 'tools', label: tools.length === 1 ? 'Tool' : 'Tools', values: tools.map((code) => ({ code })) },
    prefixes === undefined
      ? { key: 'rooms', label: 'Rooms', values: [], text: UNCHANGED }
      : prefixes.length === 0
        ? { key: 'rooms', label: 'Rooms', values: [], text: 'none' }
        : { key: 'rooms', label: 'Rooms', values: prefixes.map((code) => ({ code, room: ROOM_LABEL[roomOf(code)] })) },
    block.expiresInSeconds === undefined
      ? { key: 'expires', label: 'Expires', values: [], text: UNCHANGED }
      : { key: 'expires', label: 'Expires', values: [], text: expiryText(block.expiresInSeconds) },
    { key: 'session', label: 'Session-bound', values: [], text: block.sessionBound ? 'yes' : 'no' },
    block.boundTools.length === 0
      ? { key: 'bound', label: 'Fingerprint-bound tools', values: [], text: 'none' }
      : { key: 'bound', label: 'Fingerprint-bound tools', values: block.boundTools.map((code) => ({ code })) },
  ];
}
