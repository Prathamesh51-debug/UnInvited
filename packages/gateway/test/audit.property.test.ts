import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createArgsDigester, createFileAuditSink } from '../src/audit.js';
import type { AuditEvent } from '../src/audit.js';

describe('audit log', () => {
  // Feature: gateway-pinning, Property 5: Audit events never hold argument values
  // **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5**
  it('Property 5: audit events never hold argument values', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-audit-p5-'));
    try {
      const digest = createArgsDigester();
      const sink = createFileAuditSink(path.join(dir, 'audit.jsonl'));
      await fc.assert(
        fc.asyncProperty(fc.stringMatching(/^[a-z0-9]{1,12}$/), fc.boolean(), async (s, nested) => {
          const marker = `ZZ-SECRET-${s}-QQ`;
          const args = nested ? { a: [{ b: marker }], c: 1 } : { k: marker };
          const event: AuditEvent = {
            v: 1,
            ts: 'now',
            kind: 'call',
            alias: 'crypt',
            tool: 'read_file',
            verdict: 'ALLOW',
            reasons: ['ok'],
            argsDigest: digest(args),
          };
          await sink.write(event);
          const raw = await readFile(path.join(dir, 'audit.jsonl'), 'utf8');
          expect(JSON.stringify(event)).not.toContain(marker);
          expect(raw).not.toContain(marker);
        }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
