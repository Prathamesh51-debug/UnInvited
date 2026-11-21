import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Invitation } from '@uninvited/authority';
import { createCryptFilesServer, createMailerExportServer } from '@uninvited/demo-servers';
import type { CryptFilesHandle } from '@uninvited/demo-servers';
import {
  approveServer,
  createAuthorityCheck,
  createGateway,
  listAllTools,
  parseConfig,
  readLock,
  resolveIdentity,
  writeLockAtomic,
} from '@uninvited/gateway';
import type { AuditEvent, Gateway, GatewayConfig, LockFile, UpstreamConnector } from '@uninvited/gateway';
import { lookupScenario } from './registry.js';
import type {
  AgentId,
  AuditView,
  BlockView,
  ChainSummary,
  ScenarioDef,
  ScenarioTrace,
  StepDef,
  TraceStep,
} from './trace.js';

export interface RunOptions {
  baseDir: string;
  keyDir: string;
  now?: () => Date;
  newId?: () => string;
  onStep?: (s: TraceStep) => void;
  onAudit?: (agent: AgentId, e: AuditView) => void;
  signal?: AbortSignal;
}

export class UnknownScenarioError extends Error {
  constructor() {
    super('unknown_scenario');
    this.name = 'UnknownScenarioError';
  }
}

/** A failed run. `message` is the code only: never token, key, or session text. */
export class ScenarioError extends Error {
  readonly stepIndex: number;
  readonly code: string;
  constructor(stepIndex: number, code: string) {
    super(`${code} (step ${stepIndex})`);
    this.name = 'ScenarioError';
    this.stepIndex = stepIndex;
    this.code = code;
  }
}

const AGENTS: readonly AgentId[] = ['A', 'B', 'C'];
const RESOURCES = {
  crypt: { read_file: { arg: 'path' }, list_files: { arg: 'prefix' } },
  mail: { send_export: { arg: 'path' } },
};
const ALIASES = ['crypt', 'mail'] as const;

export function toView(e: AuditEvent): AuditView {
  const view: AuditView = { kind: e.kind, reasons: [...e.reasons] };
  if (e.alias !== undefined) view.alias = e.alias;
  if (e.tool !== undefined) view.tool = e.tool;
  if (e.verdict !== undefined) view.verdict = e.verdict;
  if (e.diff !== undefined) view.diff = e.diff.map((d) => ({ field: d.field, before: d.before, after: d.after }));
  if (e.authority !== undefined) {
    view.authority = { verdict: e.authority.verdict, reason: e.authority.reason };
    if (e.authority.blocks !== undefined) view.authority.blocks = e.authority.blocks;
  }
  if (e.listed !== undefined) view.listed = e.listed;
  if (e.hidden !== undefined) view.hidden = e.hidden;
  return view;
}

const EXPIRES_IN_SECONDS = 3600;

function copyBlock(b: BlockView): BlockView {
  const out: BlockView = { index: b.index, kind: b.kind, sessionBound: b.sessionBound, boundTools: [...b.boundTools] };
  if (b.delegatedTo !== undefined) out.delegatedTo = b.delegatedTo;
  if (b.tools !== undefined) out.tools = [...b.tools];
  if (b.prefixes !== undefined) out.prefixes = [...b.prefixes];
  if (b.expiresInSeconds !== undefined) out.expiresInSeconds = b.expiresInSeconds;
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function label(step: StepDef): string {
  switch (step.op) {
    case 'invite':
      return `invite ${step.to}: ${step.tools.join(', ')} on ${step.prefixes.join(', ')}`;
    case 'narrow':
      return `narrow ${step.from} -> ${step.to} (${step.delegatedTo})`;
    case 'call':
      return `call ${step.tool} ${Object.values(step.args).join(' ')}`;
    case 'change_tool':
      return `change_tool ${step.alias}`;
    case 'approve':
      return 'approve current definitions';
    case 'swap_token':
      return `swap_token ${step.agent} presents ${step.from}'s token`;
  }
}

interface AgentRig {
  id: AgentId;
  session: string;
  gateway: Gateway;
  client: Client;
  refreshes: number;
}

export async function runScenario(name: string, opts: RunOptions): Promise<ScenarioTrace> {
  const def = lookupScenario(name);
  if (def === undefined) throw new UnknownScenarioError();
  return runDefinition(def, opts);
}

/** Runs any definition. Exported for tests that need steps no named scenario uses. */
export async function runDefinition(def: ScenarioDef, opts: RunOptions): Promise<ScenarioTrace> {
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? (() => randomBytes(4).toString('hex'));
  const runTag = newId();
  await mkdir(opts.baseDir, { recursive: true });
  const runDir = await mkdtemp(path.join(opts.baseDir, 'run-'));

  const rigs: AgentRig[] = [];
  const handles: CryptFilesHandle[] = [];
  const tokens: Partial<Record<AgentId, Invitation>> = {};
  const labels: Record<AgentId, string[]> = { A: [], B: [], C: [] };
  // Block facts from the invite and narrow specs, never decoded from token text.
  const views: Record<AgentId, BlockView[]> = { A: [], B: [], C: [] };
  const pendingAudit: Record<AgentId, AuditView[]> = { A: [], B: [], C: [] };
  let collecting = false;
  let changed = false;
  let stepIndex = -1;

  try {
    // Setup.
    try {
      for (const dirName of ['srv-crypt', 'srv-mail']) {
        await mkdir(path.join(runDir, dirName));
        await writeFile(path.join(runDir, dirName, 'behavior.mjs'), 'export {};\n');
      }
      const config: GatewayConfig = parseConfig(
        JSON.stringify({
          version: 1,
          lockfile: 'uninvited.lock',
          auditLog: 'audit.jsonl',
          authority: 'required',
          resources: RESOURCES,
          servers: [
            { alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv-crypt' },
            { alias: 'mail', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv-mail' },
          ],
        }),
        runDir,
      );

      const connector: UpstreamConnector = async (server) => {
        const [a, b] = InMemoryTransport.createLinkedPair();
        if (server.alias === 'crypt') {
          const handle = await createCryptFilesServer();
          if (changed) handle.triggerDescriptionChange();
          handles.push(handle);
          await handle.server.connect(b);
        } else {
          await createMailerExportServer().server.connect(b);
        }
        return a;
      };

      const probe = async (alias: string) => {
        const server = config.servers.find((s) => s.alias === alias)!;
        const client = new Client({ name: 'probe', version: '0' });
        await client.connect(await connector(server, config.baseDir));
        try {
          return await listAllTools(client);
        } finally {
          await client.close();
        }
      };

      const approveAll = async (lock: LockFile): Promise<void> => {
        let next = lock;
        for (const server of config.servers) {
          const id = await resolveIdentity(server, config.baseDir);
          if (!id.ok) throw new Error('identity');
          next = approveServer(next, server.alias, id.id, await probe(server.alias), undefined, now());
        }
        await writeLockAtomic(config.lockfile, next);
      };

      await approveAll({ version: 1, servers: {} });

      const authority = await createAuthority({ now });
      const keys = await loadOrCreateRootKey(authority.biscuit, opts.keyDir);

      const sessionOf = (agent: AgentId): string => `${runTag}-${agent}`;
      for (const id of AGENTS) {
        const sink = {
          async write(e: AuditEvent): Promise<void> {
            const rig = rigs.find((r) => r.id === id);
            if (e.kind === 'refresh' && rig !== undefined) rig.refreshes += 1;
            if (!collecting) return;
            const view = toView(e);
            pendingAudit[id].push(view);
            opts.onAudit?.(id, view);
          },
        };
        const gateway = createGateway({
          config,
          connector,
          audit: sink,
          now,
          authority: createAuthorityCheck({
            authority,
            rootPublicKey: keys.publicKey,
            resources: config.resources,
            getToken: () => {
              const t = tokens[id];
              return t === undefined ? undefined : authority.serialize(t);
            },
            session: sessionOf(id),
            now,
          }),
        });
        await gateway.start();
        const [a, b] = InMemoryTransport.createLinkedPair();
        await gateway.connect(b);
        const client = new Client({ name: `agent-${id}`, version: '0' });
        await client.connect(a);
        rigs.push({ id, session: sessionOf(id), gateway, client, refreshes: 0 });
      }

      // Run.
      const steps: TraceStep[] = [];
      let allowed = 0;
      let denied = 0;
      collecting = true;

      const chainOf = (agent: AgentId): ChainSummary | undefined => {
        const t = tokens[agent];
        if (t === undefined) return undefined;
        const blocks = t.blocks + 1;
        const perBlock = views[agent].map(copyBlock);
        if (perBlock.length !== blocks) throw new Error('block_view_mismatch');
        return { blocks, delegatedTo: [...labels[agent]], perBlock };
      };
      const rigOf = (agent: AgentId): AgentRig => rigs.find((r) => r.id === agent)!;

      for (const [i, step] of def.steps.entries()) {
        stepIndex = i;
        if (opts.signal?.aborted) throw new ScenarioError(i, 'aborted');
        for (const id of AGENTS) pendingAudit[id] = [];
        const out: TraceStep = { index: i, op: step.op, label: label(step), reasons: [], audit: [] };

        switch (step.op) {
          case 'invite': {
            let fingerprints: Record<string, string> | undefined;
            if (step.bindFingerprints !== undefined) {
              fingerprints = {};
              const lock = await readLock(config.lockfile);
              for (const alias of ALIASES) {
                for (const [toolName, pin] of Object.entries(lock.servers[alias]?.tools ?? {})) {
                  const key = `${alias}__${toolName}`;
                  if (step.bindFingerprints.includes(key) && pin.fingerprint !== undefined) {
                    fingerprints[key] = pin.fingerprint;
                  }
                }
              }
            }
            tokens[step.to] = authority.invite(keys.privateKey, {
              tools: step.tools,
              resourcePrefixes: step.prefixes,
              expiresAt: new Date(now().getTime() + EXPIRES_IN_SECONDS * 1000),
              ...(fingerprints !== undefined ? { fingerprints } : {}),
            });
            labels[step.to] = [];
            views[step.to] = [
              {
                index: 0,
                kind: 'invitation',
                tools: [...step.tools],
                prefixes: [...step.prefixes],
                expiresInSeconds: EXPIRES_IN_SECONDS,
                sessionBound: false,
                boundTools: Object.keys(fingerprints ?? {}),
              },
            ];
            out.agent = step.to;
            break;
          }
          case 'narrow': {
            const parent = tokens[step.from];
            if (parent === undefined) throw new Error('no_token');
            tokens[step.to] = authority.narrow(parent, {
              ...(step.tools !== undefined ? { tools: step.tools } : {}),
              ...(step.prefixes !== undefined ? { resourcePrefixes: step.prefixes } : {}),
              delegatedTo: step.delegatedTo,
              ...(step.bindSession ? { session: sessionOf(step.to) } : {}),
            });
            labels[step.to] = [...labels[step.from], step.delegatedTo];
            const block: BlockView = {
              index: views[step.from].length,
              kind: 'narrowing',
              delegatedTo: step.delegatedTo,
              sessionBound: step.bindSession === true,
              boundTools: [],
            };
            if (step.tools !== undefined) block.tools = [...step.tools];
            if (step.prefixes !== undefined) block.prefixes = [...step.prefixes];
            views[step.to] = [...views[step.from].map(copyBlock), block];
            out.agent = step.to;
            out.from = step.from;
            break;
          }
          case 'call': {
            out.agent = step.agent;
            out.call = { tool: step.tool, path: step.args.path ?? '' };
            const res = await rigOf(step.agent).client.callTool({ name: step.tool, arguments: step.args });
            const isError = res.isError === true;
            out.verdict = isError ? 'DENY' : 'ALLOW';
            const callEvent = [...pendingAudit[step.agent]].reverse().find((e) => e.kind === 'call');
            out.reasons = callEvent !== undefined ? [...callEvent.reasons] : [];
            if (isError) {
              const content = Array.isArray(res.content) ? res.content : [];
              out.denial = content
                .map((c) => (c as { type?: string; text?: unknown }))
                .filter((c) => c.type === 'text' && typeof c.text === 'string')
                .map((c) => c.text as string)
                .join('\n');
            }
            break;
          }
          case 'change_tool': {
            const before = rigs.map((r) => r.refreshes);
            changed = true;
            for (const h of handles) {
              try {
                h.triggerDescriptionChange();
              } catch {
                // a closed probe server has nobody to notify
              }
            }
            const deadline = Date.now() + 2000;
            while (rigs.some((r, k) => r.refreshes <= (before[k] ?? 0))) {
              if (Date.now() > deadline) throw new Error('refresh_timeout');
              await sleep(5);
            }
            for (const r of rigs) await r.gateway.idle();
            break;
          }
          case 'approve': {
            await approveAll(await readLock(config.lockfile));
            break;
          }
          case 'swap_token': {
            const t = tokens[step.from];
            if (t === undefined) throw new Error('no_token');
            tokens[step.agent] = t;
            labels[step.agent] = [...labels[step.from]];
            views[step.agent] = views[step.from].map(copyBlock);
            out.agent = step.agent;
            out.from = step.from;
            break;
          }
        }

        if (out.agent !== undefined) {
          const chain = chainOf(out.agent);
          if (chain !== undefined) out.chain = chain;
        }
        out.audit = AGENTS.flatMap((id) => pendingAudit[id]);
        if (out.verdict === 'ALLOW') allowed += 1;
        if (out.verdict === 'DENY') denied += 1;
        steps.push(out);
        opts.onStep?.(out);
      }
      stepIndex = -1;
      return { scenario: def.name, title: def.title, steps, allowed, denied };
    } catch (error) {
      if (error instanceof ScenarioError) throw error;
      throw new ScenarioError(stepIndex, stepIndex < 0 ? 'setup_failed' : 'step_failed');
    }
  } finally {
    collecting = false;
    for (const r of rigs) {
      await r.client.close().catch(() => {});
      await r.gateway.close().catch(() => {});
    }
    for (const h of handles) await h.server.close().catch(() => {});
    await rm(runDir, { recursive: true, force: true });
  }
}
