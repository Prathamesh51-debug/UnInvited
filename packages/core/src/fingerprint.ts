import { createHash } from 'node:crypto';
import { canonicalize } from './canonicalize.js';
import type { Json } from './canonicalize.js';

export const FINGERPRINT_FIELDS = ['name', 'description', 'inputSchema', 'outputSchema', 'annotations'] as const;
export type FingerprintField = (typeof FINGERPRINT_FIELDS)[number];
export type Fingerprint = `sha256:${string}`;

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema: Json;
  outputSchema?: Json;
  annotations?: Json;
  [other: string]: unknown;
}

export interface FieldChange {
  field: FingerprintField;
  before: Json | undefined;
  after: Json | undefined;
}

/** The only place that decides which fields count. Absent (undefined) fields are dropped; null is kept. */
function project(tool: ToolDefinition): Partial<Record<FingerprintField, Json>> {
  const out: Partial<Record<FingerprintField, Json>> = {};
  for (const field of FINGERPRINT_FIELDS) {
    const value = tool[field] as Json | undefined;
    if (value !== undefined) out[field] = value;
  }
  return out;
}

export function fingerprintTool(tool: ToolDefinition): Fingerprint {
  const hex = createHash('sha256').update(canonicalize(project(tool)), 'utf8').digest('hex');
  return `sha256:${hex}`;
}

export function diffTools(a: ToolDefinition, b: ToolDefinition): FieldChange[] {
  const pa = project(a);
  const pb = project(b);
  const changes: FieldChange[] = [];
  for (const field of FINGERPRINT_FIELDS) {
    const before = pa[field];
    const after = pb[field];
    const cb = before === undefined ? undefined : canonicalize(before);
    const ca = after === undefined ? undefined : canonicalize(after);
    if (cb !== ca) changes.push({ field, before, after });
  }
  return changes;
}
