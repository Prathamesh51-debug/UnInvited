import type { AgentId, TraceStep } from '@uninvited/scenarios/trace';
import { roomOf, type TargetId } from './rooms';

export type { RoomId, TargetId } from './rooms';

/** `changed` is "Not who you invited". */
export type EdgeState = 'lit' | 'blocked' | 'changed';
export type RoomState = 'idle' | 'lit' | 'blocked';

export interface CallEdge {
  step: number;
  agent: AgentId;
  target: TargetId;
  tool: string;
  path: string;
  state: EdgeState;
  reasons: string[];
}

export interface GraphAgent {
  id: AgentId;
  parent: AgentId | 'host';
  delegatedTo?: string;
  swappedFrom?: AgentId;
}

export interface GraphModel {
  /** In order of first appearance. */
  agents: GraphAgent[];
  /** One per call step with a verdict and a `call`, in step order. */
  edges: CallEdge[];
  /** true = marked "Not who you invited". */
  doors: { crypt: boolean; mail: boolean };
  /** lit if any lit edge, else blocked if any blocked or changed edge, else idle. */
  rooms: Record<TargetId, RoomState>;
}

/** The same strings `describeEvent` in `labels.ts` uses for these verdicts. */
export const STATE_LABEL: Record<EdgeState, string> = {
  lit: 'Allowed',
  blocked: 'UnInvited (denied)',
  changed: 'Not who you invited',
};

const IDENTITY_REASONS = new Set(['tool_changed', 'tool_quarantined', 'identity_mismatch']);

function targetOf(tool: string, path: string): TargetId {
  return tool.startsWith('mail__') ? 'mailer' : roomOf(path);
}

function edgeState(step: TraceStep, tool: string, changedSeen: boolean): EdgeState {
  if (step.verdict === 'ALLOW') return 'lit';
  if (step.reasons.some((r) => IDENTITY_REASONS.has(r))) return 'changed';
  if (changedSeen && step.reasons.includes('authority_denied') && tool.startsWith('crypt__')) return 'changed';
  return 'blocked';
}

/** Pure: derives the delegation graph from trace steps in order. The input is not mutated. */
export function buildGraph(steps: readonly TraceStep[]): GraphModel {
  const agents: GraphAgent[] = [];
  const edges: CallEdge[] = [];
  const doors = { crypt: false, mail: false };
  let changedSeen = false;

  const upsert = (id: AgentId): GraphAgent => {
    let agent = agents.find((a) => a.id === id);
    if (agent === undefined) {
      agent = { id, parent: 'host' };
      agents.push(agent);
    }
    return agent;
  };

  for (const step of steps) {
    switch (step.op) {
      case 'invite':
        if (step.agent !== undefined) upsert(step.agent).parent = 'host';
        break;
      case 'narrow':
        if (step.agent !== undefined) {
          const agent = upsert(step.agent);
          agent.parent = step.from ?? 'host';
          const label = step.chain?.delegatedTo.at(-1);
          if (label !== undefined) agent.delegatedTo = label;
        }
        break;
      case 'swap_token':
        if (step.agent !== undefined) {
          const agent = upsert(step.agent);
          if (step.from !== undefined) agent.swappedFrom = step.from;
        }
        break;
      case 'change_tool':
        changedSeen = true;
        break;
      case 'call':
        if (step.verdict !== undefined && step.call !== undefined && step.agent !== undefined) {
          const { tool, path } = step.call;
          const state = edgeState(step, tool, changedSeen);
          edges.push({ step: step.index, agent: step.agent, target: targetOf(tool, path), tool, path, state, reasons: [...step.reasons] });
          if (state === 'changed') {
            if (tool.startsWith('crypt__')) doors.crypt = true;
            if (tool.startsWith('mail__')) doors.mail = true;
          }
        }
        break;
      case 'approve':
        break;
    }
  }

  const rooms: Record<TargetId, RoomState> = { study: 'idle', cases: 'idle', cellar: 'idle', mailer: 'idle' };
  for (const e of edges) {
    if (e.state === 'lit') rooms[e.target] = 'lit';
    else if (rooms[e.target] === 'idle') rooms[e.target] = 'blocked';
  }
  return { agents, edges, doors, rooms };
}
