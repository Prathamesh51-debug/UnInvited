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

export interface ChainSummary {
  blocks: number;
  delegatedTo: string[];
}

export interface AuditView {
  kind: string;
  alias?: string;
  tool?: string;
  verdict?: Verdict;
  reasons: string[];
  fingerprint?: string;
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
}

export interface ScenarioTrace {
  scenario: string;
  title: string;
  steps: TraceStep[];
  allowed: number;
  denied: number;
}
