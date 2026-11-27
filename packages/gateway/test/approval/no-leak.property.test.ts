import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import * as z from 'zod/v4';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApprovalGate } from '../../src/approval/gate.js';
import { createFileApprovalStore } from '../../src/approval/file-store.js';
import { createFileRulesSource } from '../../src/approval/file-rules-source.js';
import { parseConfig } from '../../src/config.js';
import type { GatewayConfig } from '../../src/config.js';
import type { AuthorityCheck } from '../../src/decision.js';
import { createGatewayEvents } from '../../src/events.js';
import type { GatewayEvent } from '../../src/events.js';
import { createLocalApprovalsPort } from '../../src/console/local/approvals.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';
import type { ConsoleBackend } from '../../src/console/backend.js';
import { writeLockAtomic } from '../../src/lockfile.js';
import { approveServer } from '../../src/pins.js';
import { createGateway } from '../../src/proxy.js';
import { listAllTools, resolveIdentity } from '../../src/upstream.js';
import type { UpstreamConnector } from '../../src/upstream.js';

// Feature: human-approval, Property 5: No output carries argument values or tokens

const START = 1_000_000;
const HOLD_MS = 1000;
const GRACE_MS = 5000;
const MAX_PENDING = 3;
const ALLOWED_LIST_KEYS = new Set(['id', 'alias', 'tool', 'resource', 'argNames', 'preview', 'state', 'expiresInMs']);

type Kind = 'plain' | 'cred' | 'hex' | 'long' | 'secretNamed';
const KIND_NAME: Record<Kind, string> = { plain: 'note', cred: 'comment', hex: 'ref', long: 'body', secretNamed: 'api_key' };
const CRED_PREFIX = ['sk-', 'ghp_', 'eyJ', 'Bearer ', 'AKIA', 'xoxb-'];

type AuthMode = 'ok' | 'deny' | 'throw' | 'commitThrow';
type Outcome = 'allow' | 'deny' | 'timeout' | 'abort' | 'lapseAllow';
type ConsoleOp = 'rules' | 'putRules' | 'decideUnknown' | 'decideBad' | 'noAuth';

interface CallSpec {
  outcome: Outcome;
  auth: AuthMode;
  kinds: Kind[];
  head: string;
  tokenAsArg: boolean;
}

const callArb: fc.Arbitrary<CallSpec> = fc.record({
  outcome: fc.constantFrom<Outcome>('allow', 'deny', 'timeout', 'abort', 'lapseAllow'),
  auth: fc.constantFrom<AuthMode>('ok', 'ok', 'ok', 'deny', 'throw', 'commitThrow'),
  kinds: fc.uniqueArray(fc.constantFrom<Kind>('plain', 'cred', 'hex', 'long', 'secretNamed'), { maxLength: 5 }),
  head: fc.stringMatching(/^[A-Za-z0-9]{4}$/),
  tokenAsArg: fc.boolean(),
});
const runArb = fc.record({
  preview: fc.boolean(),
  token: fc.stringMatching(/^[A-Za-z0-9_-]{30,90}$/),
  calls: fc.array(callArb, { minLength: 1, maxLength: 4 }),
  consoleOps: fc.array(fc.constantFrom<ConsoleOp>('rules', 'putRules', 'decideUnknown', 'decideBad', 'noAuth'), { maxLength: 4 }),
});

interface Entry {
  label: string;
  text: string;
}

/** Returns the first label and forbidden value that appears in an entry. */
function findLeak(entries: readonly Entry[], forbidden: ReadonlyMap<string, string>): string | undefined {
  for (const e of entries) {
    for (const [name, value] of forbidden) {
      if (value.length > 0 && e.text.includes(value)) return `${e.label} contains ${name}`;
    }
  }
  return undefined;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

function raw(port: number, method: string, p: string, auth: string | undefined, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: `127.0.0.1:${port}` };
    if (auth !== undefined) headers['Authorization'] = `Bearer ${auth}`;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(body));
    }
    const req = request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

let dir: string;
let config: GatewayConfig;
let runNo = 0;
let upstreamCalls = 0;
const stats = {
  holds: 0,
  listsWithPending: 0,
  previewsChecked: 0,
  credPreviewsChecked: 0,
  plainPreviewsChecked: 0,
  denyTexts: 0,
  forwarded: 0,
  approvalEvents: 0,
  approvalAuditLines: 0,
  authLeakPaths: 0,
};

const connector: UpstreamConnector = async () => {
  const server = new McpServer({ name: 'spy', version: '1.0.0' });
  server.registerTool(
    'read_file',
    { description: 'Read a file by absolute path.', inputSchema: z.object({ path: z.string() }) },
    async () => {
      upstreamCalls += 1;
      return { content: [{ type: 'text' as const, text: 'FORWARDED' }] };
    },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  return a;
};

const real = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (await cond()) return;
    await new Promise<void>((r) => setImmediate(r));
    if (i > 1000) await real(1);
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  delete process.env['NODE_ENV'];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-leak-prop-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      authority: 'off',
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      resources: { spy: { read_file: { arg: 'path' } } },
      servers: [{ alias: 'spy', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const c = new Client({ name: 't', version: '0' });
  await c.connect(await connector(config.servers[0]!, config.baseDir));
  const tools = await listAllTools(c);
  await c.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'spy', id.id, tools, undefined, new Date()));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function buildArgs(spec: CallSpec, token: string, n: number, forbidden: Map<string, string>) {
  const canary = `CNRY${String(n).padStart(2, '0')}${Math.random().toString(36).slice(2, 12).padEnd(10, 'x')}`;
  const pathValue = `/case/${canary}/notes.md`;
  forbidden.set(`path value #${n}`, pathValue);
  forbidden.set(`path canary #${n}`, canary);
  const args: Record<string, string> = { path: pathValue };
  const expect: Record<string, { value: string; credLike: boolean }> = {};
  let i = 0;
  for (const kind of spec.kinds) {
    const c = `CNRY${n}k${i++}${Math.random().toString(36).slice(2, 10).padEnd(8, 'y')}`;
    forbidden.set(`${kind} canary #${n}.${i}`, c);
    let value: string;
    let credLike = true;
    if (kind === 'plain') {
      value = `${spec.head}${c} and some text`;
      credLike = false;
    } else if (kind === 'cred') value = `${CRED_PREFIX[(n + i) % CRED_PREFIX.length]!}${c}`;
    else if (kind === 'hex') value = `${c}${'0123456789abcdef'.repeat(2)}`;
    else if (kind === 'long') value = `${spec.head}${c} ${'lorem ipsum '.repeat(8)}`;
    else value = `${spec.head}${c} plain words`;
    args[KIND_NAME[kind]] = value;
    forbidden.set(`${kind} value #${n}.${i}`, value);
    expect[KIND_NAME[kind]] = { value, credLike };
  }
  if (spec.tokenAsArg) {
    args['session_token'] = token;
    expect['session_token'] = { value: token, credLike: true };
  }
  return { args, expect, pathValue };
}

/** Runs one generated scenario; returns the first violation. */
async function run(input: {
  preview: boolean;
  token: string;
  calls: CallSpec[];
  consoleOps: ConsoleOp[];
}): Promise<string | undefined> {
  const n = runNo++;
  const runDir = path.join(dir, `run-${n}`);
  await mkdir(runDir);
  const configPath = path.join(runDir, 'uninvited.config.json');
  const settings = {
    rules: [{ tool: 'spy/read_file', resourcePrefix: '/case/', preview: input.preview }],
    holdMs: HOLD_MS,
    graceMs: GRACE_MS,
    maxPending: MAX_PENDING,
  };
  await writeFile(configPath, JSON.stringify({ version: 1, servers: [], approvals: settings }), 'utf8');
  await writeFile(config.auditLog, '');
  upstreamCalls = 0;

  const forbidden = new Map<string, string>();
  forbidden.set('invitation token', input.token);
  forbidden.set('invitation token head', input.token.slice(0, 24));

  const clock = { t: START };
  const sleepers = new Set<() => void>();
  const sleep = (_ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve) => {
      if (signal?.aborted === true) return resolve();
      const wake = (): void => {
        sleepers.delete(wake);
        resolve();
      };
      sleepers.add(wake);
      signal?.addEventListener('abort', wake, { once: true });
    });
  const step = (ms: number): void => {
    clock.t += ms;
    for (const w of [...sleepers]) w();
  };

  const events = createGatewayEvents();
  const seen: GatewayEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const approvalDir = path.join(runDir, 'approvals');
  const store = await createFileApprovalStore('local', { dir: approvalDir, now: () => clock.t });
  const gate = createApprovalGate({
    store,
    resources: config.resources,
    rules: createFileRulesSource(configPath),
    events,
    now: () => clock.t,
    sleep,
    pollMs: 250,
  });
  const port = createLocalApprovalsPort({ configPath, approvalDir, auditLog: config.auditLog, now: () => clock.t });

  let mode: AuthMode = 'ok';
  const authority: AuthorityCheck = async () => {
    if (mode === 'throw') throw new Error(`bad invitation ${input.token}`);
    const detail = { verdict: mode === 'deny' ? ('DENY' as const) : ('ALLOW' as const), reason: mode === 'deny' ? ('authority_denied' as const) : ('ok' as const), blocks: 2 };
    if (mode === 'deny') return { verdict: 'DENY', reasons: ['authority_denied'], authority: detail };
    return {
      verdict: 'ALLOW',
      reasons: ['ok'],
      authority: detail,
      ...(mode === 'commitThrow'
        ? {
            commit: async () => {
              throw new Error(`budget failed ${input.token}`);
            },
          }
        : {}),
    };
  };

  const gateway = createGateway({ config, connector, approvalGate: gate, events, authority });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);

  const accessLog: string[] = [];
  let server: ConsoleServer | undefined;
  const outputs: Entry[] = [];
  const logs: Entry[] = [];
  const pathToExpect = new Map<string, Record<string, { value: string; credLike: boolean }>>();
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    logs.push({ label: 'stderr', text: typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8') });
    return true;
  });
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    logs.push({ label: 'stdout', text: typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8') });
    return true;
  });

  try {
    server = await startConsoleServer({
      backend: { approvals: port } as unknown as ConsoleBackend,
      assetsDir: path.join(runDir, 'no-assets'),
      rateLimit: { max: 1_000_000, windowMs: 60_000 },
      log: (line) => accessLog.push(line),
    });
    const ex = await raw(server.port, 'POST', '/api/session', undefined, JSON.stringify({ secret: server.secret }));
    const session = (JSON.parse(ex.text) as { session: string }).session;
    forbidden.set('console secret', server.secret);
    forbidden.set('console session', session);

    const consoleCall = async (label: string, method: string, p: string, auth: string | undefined, body?: string): Promise<Reply> => {
      const r = await raw(server!.port, method, p, auth, body);
      outputs.push({ label, text: `${r.status}\n${JSON.stringify(r.headers)}\n${r.text}` });
      return r;
    };

    /** Lists approvals; checks the shape and the preview; scans the rest of the response. */
    const listApprovals = async (label: string): Promise<{ id: string; resource?: string }[] | string> => {
      const r = await raw(server!.port, 'GET', '/api/approvals', session);
      if (r.status !== 200) return `${label}: status ${r.status}`;
      const view = JSON.parse(r.text) as { pending: Record<string, unknown>[] };
      if (view.pending.length > 0) stats.listsWithPending++;
      const stripped: Record<string, unknown>[] = [];
      for (const p of view.pending) {
        for (const k of Object.keys(p)) if (!ALLOWED_LIST_KEYS.has(k)) return `${label}: unexpected list key ${k}`;
        const { resource, preview, ...rest } = p as { resource?: string; preview?: Record<string, string> };
        const exp = typeof resource === 'string' ? pathToExpect.get(resource) : undefined;
        if (resource !== undefined && exp === undefined) return `${label}: resource ${resource} is not a generated path`;
        if (!input.preview) {
          if (preview !== undefined) return `${label}: preview present with preview off`;
        } else if (preview !== undefined) {
          const names = Object.keys(preview);
          if (names.length > 16) return `${label}: preview has ${names.length} entries`;
          for (const [name, shown] of Object.entries(preview)) {
            stats.previewsChecked++;
            if (shown.length > 40) return `${label}: preview of ${name} is ${shown.length} characters`;
            const e = exp?.[name];
            if (name === 'path') {
              if (!/^\(\d+ chars\)$/.test(shown)) return `${label}: path preview is ${JSON.stringify(shown)}`;
              continue;
            }
            if (e === undefined) return `${label}: preview of unexpected argument ${name}`;
            const lenOnly = `(${e.value.length} chars)`;
            if (e.credLike) {
              stats.credPreviewsChecked++;
              if (shown !== lenOnly) return `${label}: credential-looking ${name} previewed as ${JSON.stringify(shown)}`;
            } else {
              stats.plainPreviewsChecked++;
              if (shown !== lenOnly && shown !== `${e.value.slice(0, 4)}… ${lenOnly}`) {
                return `${label}: plain ${name} previewed as ${JSON.stringify(shown)}`;
              }
            }
          }
        }
        stripped.push(rest);
      }
      outputs.push({ label, text: `${r.status}\n${JSON.stringify(r.headers)}\n${JSON.stringify({ pending: stripped })}` });
      return view.pending.map((p) => ({ id: p['id'] as string, ...(typeof p['resource'] === 'string' ? { resource: p['resource'] } : {}) }));
    };

    const textOf = (r: unknown): string => JSON.stringify(r);
    const decide = async (id: string, d: 'allow' | 'deny'): Promise<void> => {
      await consoleCall(`decide ${d}`, 'POST', `/api/approvals/${id}/decision`, session, JSON.stringify({ decision: d }));
    };
    const waitHeld = (): Promise<void> => until(() => sleepers.size >= 1, 'a held call');

    for (const spec of input.calls) {
      const built = buildArgs(spec, input.token, pathToExpect.size, forbidden);
      pathToExpect.set(built.pathValue, built.expect);
      const callOnce = (signal?: AbortSignal) =>
        agent.callTool({ name: 'spy__read_file', arguments: built.args }, signal === undefined ? undefined : { signal });
      mode = spec.auth;
      const finishText = (res: unknown): void => {
        outputs.push({ label: 'MCP result', text: textOf(res) });
        const r = res as { isError?: boolean; content?: { text?: string }[] };
        if (r.isError === true) stats.denyTexts++;
        else if (r.content?.[0]?.text === 'FORWARDED') stats.forwarded++;
      };

      if (spec.auth === 'deny' || spec.auth === 'throw') {
        stats.authLeakPaths++;
        finishText(await callOnce());
        continue;
      }
      if (spec.outcome === 'abort') {
        const ac = new AbortController();
        const q = callOnce(ac.signal);
        q.catch(() => {});
        await waitHeld();
        stats.holds++;
        const l = await listApprovals('list while held');
        if (typeof l === 'string') return l;
        ac.abort();
        await q.then(
          (res) => finishText(res),
          (err: unknown) => outputs.push({ label: 'MCP abort error', text: String(err) }),
        );
        step(GRACE_MS + 1);
        continue;
      }
      const p = callOnce();
      await waitHeld();
      stats.holds++;
      const l = await listApprovals('list while held');
      if (typeof l === 'string') return l;
      const id = l[0]?.id;
      if (id === undefined) return 'no pending request while a call was held';
      if (spec.outcome === 'allow' || spec.outcome === 'deny') {
        await decide(id, spec.outcome);
        step(250);
        finishText(await p);
        step(GRACE_MS + 1);
      } else {
        step(HOLD_MS + 1);
        finishText(await p);
        const l2 = await listApprovals('list while lapsed');
        if (typeof l2 === 'string') return l2;
        if (spec.outcome === 'lapseAllow') {
          const lid = l2[0]?.id;
          if (lid !== undefined) {
            await decide(lid, 'allow');
            finishText(await callOnce());
          }
        }
        step(GRACE_MS + 1);
      }
    }

    for (const op of input.consoleOps) {
      if (op === 'rules') await consoleCall('GET rules', 'GET', '/api/approvals/rules', session);
      else if (op === 'putRules') await consoleCall('PUT rules', 'PUT', '/api/approvals/rules', session, JSON.stringify(settings));
      else if (op === 'decideUnknown') {
        await consoleCall('decide unknown', 'POST', `/api/approvals/${'f'.repeat(32)}/decision`, session, JSON.stringify({ decision: 'allow' }));
      } else if (op === 'decideBad') {
        await consoleCall('decide bad body', 'POST', `/api/approvals/${'f'.repeat(32)}/decision`, session, JSON.stringify({ decision: input.token }));
      } else await consoleCall('no bearer', 'GET', '/api/approvals', undefined);
    }
    if (upstreamCalls > input.calls.length * 2) return 'upstream was called too often';

    await server.close();
    server = undefined;
    await gate.close();
    await gateway.close();

    const auditText = await readFile(config.auditLog, 'utf8');
    for (const line of auditText.split('\n').filter((l) => l.length > 0)) {
      const o = JSON.parse(line) as { kind?: string };
      if (o.kind === 'approval') stats.approvalAuditLines++;
    }
    for (const e of seen) if (e.kind.startsWith('approval_')) stats.approvalEvents++;
    const everything: Entry[] = [
      ...outputs,
      { label: 'events', text: JSON.stringify(seen) },
      { label: 'audit log', text: auditText },
      { label: 'access log', text: accessLog.join('\n') },
      ...logs,
    ];
    return findLeak(everything, forbidden);
  } finally {
    errSpy.mockRestore();
    outSpy.mockRestore();
    step(0);
    await server?.close().catch(() => {});
    await agent.close().catch(() => {});
    await gateway.close().catch(() => {});
  }
}

describe('human-approval no leakage', () => {
  it('Property 5 control: the scanner reports a planted value', () => {
    const forbidden = new Map([['canary', 'CNRY-planted']]);
    expect(findLeak([{ label: 'x', text: 'a CNRY-planted b' }], forbidden)).toBe('x contains canary');
    expect(findLeak([{ label: 'x', text: 'clean' }], forbidden)).toBeUndefined();
  });

  // Feature: human-approval, Property 5: No output carries argument values or tokens
  it('Property 5: no event, audit line, deny text, console response, or log carries a value or token', async () => {
    await fc.assert(
      fc.asyncProperty(runArb, async (input) => {
        const violation = await run(input);
        expect(violation).toBeUndefined();
      }),
    );
    // Not vacuous: the generator must have reached holds, lists, previews, denies, events, and audit lines.
    expect(stats.holds).toBeGreaterThan(0);
    expect(stats.listsWithPending).toBeGreaterThan(0);
    expect(stats.previewsChecked).toBeGreaterThan(0);
    expect(stats.credPreviewsChecked).toBeGreaterThan(0);
    expect(stats.plainPreviewsChecked).toBeGreaterThan(0);
    expect(stats.denyTexts).toBeGreaterThan(0);
    expect(stats.authLeakPaths).toBeGreaterThan(0);
    expect(stats.approvalEvents).toBeGreaterThan(0);
    expect(stats.approvalAuditLines).toBeGreaterThan(0);
  }, 600_000);
});
