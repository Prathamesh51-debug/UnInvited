import { diffTools, fingerprintTool, FINGERPRINT_FIELDS } from '@uninvited/core';
import type { FieldChange, ToolDefinition } from '@uninvited/core';
import type { ReasonCode } from './decision.js';
import type { IdentityPin, LockFile, PinState, ToolPin } from './lockfile.js';

export type ToolState = 'approved' | 'pending' | 'quarantined';
export interface ToolEvaluation {
  state: ToolState;
  reasons: ReasonCode[];
  diff?: FieldChange[];
}

export function evaluateIdentity(
  pin: IdentityPin | undefined,
  current: string | undefined,
): { state: PinState; reasons: ReasonCode[] } {
  if (pin === undefined || pin.state === 'pending') return { state: 'pending', reasons: ['identity_unpinned'] };
  if (pin.state === 'approved' && current !== undefined && current === pin.id) return { state: 'approved', reasons: ['ok'] };
  return { state: 'quarantined', reasons: ['identity_mismatch'] };
}

export function evaluateTool(identityOk: boolean, pin: ToolPin | undefined, current: ToolDefinition): ToolEvaluation {
  if (!identityOk) {
    if (pin !== undefined && pin.state !== 'pending') return { state: 'quarantined', reasons: ['identity_mismatch'] };
    return { state: 'pending', reasons: ['identity_unpinned'] };
  }
  if (pin === undefined || pin.state === 'pending') return { state: 'pending', reasons: ['tool_pending'] };
  const diff = pin.definition === undefined ? undefined : diffTools(pin.definition, current);
  if (pin.state === 'quarantined') {
    const out: ToolEvaluation = { state: 'quarantined', reasons: ['tool_quarantined'] };
    if (diff !== undefined) out.diff = diff;
    return out;
  }
  if (pin.fingerprint !== undefined && fingerprintTool(current) === pin.fingerprint) return { state: 'approved', reasons: ['ok'] };
  const out: ToolEvaluation = { state: 'quarantined', reasons: ['tool_changed'] };
  if (diff !== undefined) out.diff = diff;
  return out;
}

/** Keeps only the fingerprinted fields. */
function project(tool: ToolDefinition): ToolDefinition {
  const out = { name: tool.name, inputSchema: tool.inputSchema } as ToolDefinition;
  for (const f of FINGERPRINT_FIELDS) if (tool[f] !== undefined) (out as Record<string, unknown>)[f] = tool[f];
  return out;
}

function cloneLock(lock: LockFile): LockFile {
  return structuredClone(lock);
}

/** Records what was seen. Never creates `approved` and never deletes. */
export function recordObservation(
  lock: LockFile,
  alias: string,
  identity: string | undefined,
  tools: readonly ToolDefinition[],
): LockFile {
  const next = cloneLock(lock);
  const server = (next.servers[alias] ??= { identity: { state: 'pending' }, tools: {} });
  if (identity !== undefined) {
    const id = server.identity;
    if (id.state === 'pending') server.identity = { state: 'pending', seen: identity };
    else if (id.id !== undefined && id.id !== identity) server.identity = { state: 'quarantined', id: id.id, seen: identity, ...(id.approvedAt !== undefined ? { approvedAt: id.approvedAt } : {}) };
  }
  for (const tool of tools) {
    const pin = server.tools[tool.name];
    const seen = fingerprintTool(tool);
    if (pin === undefined || pin.state === 'pending') {
      server.tools[tool.name] = { state: 'pending', seen };
    } else if (pin.state === 'quarantined') {
      pin.seen = seen;
    } else if (evaluateTool(true, pin, tool).state === 'quarantined') {
      server.tools[tool.name] = { ...pin, state: 'quarantined', seen };
    }
  }
  return next;
}

export function approveServer(
  lock: LockFile,
  alias: string,
  identity: string,
  tools: readonly ToolDefinition[],
  only: string | undefined,
  now: Date,
): LockFile {
  const next = cloneLock(lock);
  const approvedAt = now.toISOString();
  const server = (next.servers[alias] ??= { identity: { state: 'pending' }, tools: {} });
  server.identity = { state: 'approved', id: identity, approvedAt };
  for (const tool of tools) {
    if (only !== undefined && tool.name !== only) continue;
    const definition = project(tool);
    server.tools[tool.name] = { state: 'approved', fingerprint: fingerprintTool(definition), definition, approvedAt };
  }
  return next;
}
