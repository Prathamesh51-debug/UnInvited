import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_READ_LIMIT, auditHistory, readAuditPage } from '../../src/console/local/audit.js';

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-audit-'));
  file = path.join(dir, 'audit.jsonl');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const line = (o: Record<string, unknown>): string => `${JSON.stringify({ v: 1, reasons: [], ...o })}\n`;

describe('audit history', () => {
  it('returns newest first, filters, and skips invalid and partial lines', async () => {
    await writeFile(
      file,
      line({ ts: '2030-01-01T00:00:01Z', kind: 'call', alias: 'a', tool: 'x', verdict: 'ALLOW' }) +
        'not json\n' +
        '{"ts":1,"kind":"call"}\n' +
        line({ ts: '2030-01-01T00:00:02Z', kind: 'list', alias: 'b' }) +
        line({ ts: '2030-01-01T00:00:03Z', kind: 'call', alias: 'b', tool: 'y', verdict: 'DENY', reasons: ['r'] }) +
        '{"ts":"2030-01-01T00:00:04Z","kind":"ca',
    );
    const all = await auditHistory(file, {});
    expect(all.map((r) => r.ts)).toEqual(['2030-01-01T00:00:03Z', '2030-01-01T00:00:02Z', '2030-01-01T00:00:01Z']);
    expect((await auditHistory(file, { kind: 'call' })).length).toBe(2);
    expect((await auditHistory(file, { server: 'b', kind: 'call' }))[0]?.tool).toBe('y');
    expect((await auditHistory(file, { tool: 'x' })).length).toBe(1);
    expect((await auditHistory(file, { limit: 1 })).length).toBe(1);
  });

  it('returns nothing for a missing file', async () => {
    expect(await auditHistory(path.join(dir, 'none.jsonl'), {})).toEqual([]);
  });

  it('reads only the last 1 MiB, drops the cut first line, and pages with a cursor', async () => {
    const pad = 'p'.repeat(900);
    let text = '';
    const total = 2500; // about 2.4 MiB
    for (let i = 0; i < total; i++) text += line({ ts: `2030-01-01T00:00:00.${String(i).padStart(4, '0')}Z`, kind: 'call', tool: `t${i}`, pad });
    await writeFile(file, text);
    const first = await readAuditPage(file, { limit: 1000 });
    expect(first.rows[0]?.tool).toBe(`t${total - 1}`);
    expect(first.rows.length).toBeLessThan(total);
    expect(first.rows.length).toBeLessThanOrEqual(Math.ceil(AUDIT_READ_LIMIT / 900));
    expect(first.nextCursor).toBeGreaterThan(0);
    const oldest = first.rows[first.rows.length - 1]!.tool!;
    const second = await readAuditPage(file, { limit: 1000, cursor: first.nextCursor! });
    const newestOfSecond = Number(second.rows[0]!.tool!.slice(1));
    expect(newestOfSecond).toBe(Number(oldest.slice(1)) - 1);
  });
});
