export type AgentId = 'A' | 'B' | 'C';
export type Verdict = 'ALLOW' | 'DENY';

export type StepDef =
  | { op: 'invite'; to: AgentId; tools: string[]; prefixes: string[]; bindFingerprints?: string[] }
  | {
      op: 'narrow';
      from: AgentId;
      to: AgentId;
      tools?: string[];
      prefixes?: string[];
      delegatedTo: string;
      bindSession?: boolean;
    }
  | { op: 'call'; agent: AgentId; tool: string; args: Record<string, string> }
  | { op: 'change_tool'; alias: 'crypt' }
  | { op: 'approve' }
  | { op: 'swap_token'; agent: AgentId; from: AgentId };

export interface ScenarioDef {
  name: string;
  title: string;
  steps: StepDef[];
}

/** Facts about one block of an invitation chain, taken from the runner's specs, never from token text. */
export interface BlockView {
  /** 0 is the host's invitation. */
  index: number;
  kind: 'invitation' | 'narrowing';
  /** Narrowing blocks only. */
  delegatedTo?: string;
  /** Tools this block allows or restricts to; absent means the block adds no tool limit. */
  tools?: string[];
  /** Room prefixes, same rule as `tools`. */
  prefixes?: string[];
  /** Invitation block only. A duration, never a timestamp. */
  expiresInSeconds?: number;
  /** Whether the block is bound to a session; never the session ID. */
  sessionBound: boolean;
  /** Tool names whose fingerprint is bound; never the fingerprint itself. */
  boundTools: string[];
}

export interface ChainSummary {
  blocks: number;
  delegatedTo: string[];
  /** One entry per block; its length equals `blocks`. */
  perBlock?: BlockView[];
}

export interface AuditView {
  kind: string;
  alias?: string;
  tool?: string;
  verdict?: Verdict;
  reasons: string[];
  diff?: { field: string; before: string; after: string }[];
  authority?: { verdict: Verdict; reason: string; blocks?: number };
  listed?: number;
  hidden?: number;
}

export interface TraceStep {
  index: number;
  agent?: AgentId;
  op: StepDef['op'];
  label: string;
  verdict?: Verdict;
  reasons: string[];
  denial?: string;
  chain?: ChainSummary;
  audit: AuditView[];
  /** The agent whose invitation was narrowed or presented (narrow and swap_token steps). */
  from?: AgentId;
  /** The called tool and its `path` argument (call steps). */
  call?: { tool: string; path: string };
}

export interface ScenarioTrace {
  scenario: string;
  title: string;
  steps: TraceStep[];
  allowed: number;
  denied: number;
}
