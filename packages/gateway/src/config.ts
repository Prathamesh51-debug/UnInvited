import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as z from 'zod/v4';
import { parseApprovalSettings } from './approval/rules.js';
import type { ApprovalSettings } from './approval/types.js';
import type { LinkMode } from '@uninvited/core';
import { ALIAS_PATTERN } from './names.js';
import type { TaintConfig } from './taint.js';
import { isPresetName } from './taint-presets.js';

export const MAX_CONFIG_BYTES = 256 * 1024;

export interface StdioServerConfig {
  alias: string;
  transport: 'stdio';
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  identityDir?: string;
}
export interface HttpServerConfig {
  alias: string;
  transport: 'http';
  url: string;
  /** Values may be literal or `env:NAME`, resolved at connect time; never logged. */
  headers?: Record<string, string>;
}
export interface GatewayConfig {
  version: 1;
  lockfile: string;
  auditLog: string;
  usageDir?: string;
  /** Directory holding revoked.txt (see createFileRevocationStore). */
  revocationDir?: string;
  /** Directory of the approval store shared by `serve` and `ui`. */
  approvalDir?: string;
  /** Human-approval rules; defaults (no rules) when the section is absent. */
  approvals?: ApprovalSettings;
  /** Taint rule; absent when the section is absent. */
  taint?: TaintConfig;
  /** Secret guard; absent when the section is absent. */
  secretGuard?: { enabled: boolean; allowTools: string[] };
  /** Link guard; absent when the section is absent. */
  linkGuard?: { mode: LinkMode; allowHosts: string[] };
  authority: 'required' | 'off';
  resources: Record<string, Record<string, { arg: string }>>;
  servers: (StdioServerConfig | HttpServerConfig)[];
  baseDir: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const alias = z.string().regex(ALIAS_PATTERN);
const stdioSchema = z
  .object({
    alias,
    transport: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()).max(64).default([]),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().min(1).optional(),
    identityDir: z.string().min(1).optional(),
  })
  .strict();
const httpSchema = z
  .object({
    alias,
    transport: z.literal('http'),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict();
const toolName = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);
const resourceArg = z.object({ arg: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/) }).strict();
const GUARD_PATTERN = /^[A-Za-z0-9_-]{1,64}\/([A-Za-z0-9_.-]{1,100}|\*)$/;
const guardString = z.string().max(200).refine((s) => !s.includes('\0'), { message: 'must not contain NUL' });
const guardPattern = guardString.regex(GUARD_PATTERN, { message: 'invalid tool pattern' });
const guardHost = guardString.regex(/^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|[0-9a-f:.]*:[0-9a-f:.]*:[0-9a-f:.]*)$/, {
  message: 'must be a lowercase host name or IP literal',
});
const taintSchema = z
  .object({
    mode: z.enum(['approve', 'deny']),
    sources: z.array(guardPattern).default([]),
    sinks: z.array(guardPattern).default([]),
    allowAfterTaint: z.array(guardPattern).default([]),
    unlabeled: z.enum(['ignore', 'sink']).default('ignore'),
    presets: z.array(guardString).max(50).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.sources.length + v.sinks.length + v.allowAfterTaint.length > 200) {
      ctx.addIssue({ code: 'custom', message: 'more than 200 patterns', path: ['sources'] });
    }
  });
const secretGuardSchema = z
  .object({
    enabled: z.boolean(),
    allowTools: z.array(guardPattern).max(50).default([]),
  })
  .strict();
const linkGuardSchema = z
  .object({
    mode: z.enum(['off', 'images', 'images-and-queries']).default('images'),
    allowHosts: z.array(guardHost).max(100).default([]),
  })
  .strict();
const configSchema = z
  .object({
    version: z.literal(1),
    lockfile: z.string().min(1).default('uninvited.lock'),
    auditLog: z.string().min(1).default('.uninvited/audit.jsonl'),
    usageDir: z.string().min(1).default('.uninvited/usage'),
    revocationDir: z.string().min(1).default('.uninvited'),
    approvalDir: z.string().min(1).default('.uninvited/approvals'),
    approvals: z.unknown().optional(),
    taint: taintSchema.optional(),
    secretGuard: secretGuardSchema.optional(),
    linkGuard: linkGuardSchema.optional(),
    authority: z.enum(['required', 'off']).default('required'),
    resources: z.record(alias, z.record(toolName, resourceArg)).default({}),
    servers: z.array(z.discriminatedUnion('transport', [stdioSchema, httpSchema])).min(1).max(20),
  })
  .strict();

function isNpx(command: string): boolean {
  return command === 'npx' || command === 'npx.cmd';
}

/** Parses config text. `lockfile` and `auditLog` are resolved against `baseDir`; server paths stay as written. */
export function parseConfig(text: string, baseDir: string): GatewayConfig {
  if (Buffer.byteLength(text, 'utf8') > MAX_CONFIG_BYTES) throw new ConfigError('config is larger than 256 KiB');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError('config is not valid JSON');
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? issue.path.join('.') : 'config';
    throw new ConfigError(`invalid config at ${where}: ${issue?.message ?? 'invalid'}`);
  }
  const seen = new Set<string>();
  for (const s of parsed.data.servers) {
    if (seen.has(s.alias)) throw new ConfigError(`duplicate alias: ${s.alias}`);
    seen.add(s.alias);
    if (s.transport === 'stdio' && s.identityDir === undefined && !isNpx(s.command)) {
      throw new ConfigError(`server ${s.alias}: stdio needs identityDir or an npx command`);
    }
  }
  for (const a of Object.keys(parsed.data.resources)) {
    if (!seen.has(a)) throw new ConfigError(`resources: unknown alias: ${a}`);
  }
  const checkPattern = (field: string, p: string): void => {
    const a = p.slice(0, p.indexOf('/'));
    if (!seen.has(a)) throw new ConfigError(`${field}: unknown alias: ${a}`);
  };
  const { taint, secretGuard, linkGuard } = parsed.data;
  if (taint) {
    for (const f of ['sources', 'sinks', 'allowAfterTaint'] as const) {
      for (const p of taint[f]) checkPattern(`taint.${f}`, p);
    }
    for (const name of taint.presets) {
      if (!isPresetName(name)) throw new ConfigError(`taint.presets: unknown preset: ${name}`);
      if (!seen.has(name)) throw new ConfigError(`taint.presets: preset ${name} needs a server with alias ${name}`);
    }
  }
  if (secretGuard) for (const p of secretGuard.allowTools) checkPattern('secretGuard.allowTools', p);
  const approvals = parseApprovalSettings(parsed.data.approvals ?? {});
  if (!approvals.ok) throw new ConfigError(`invalid config at approvals: ${approvals.error}`);
  const base = path.resolve(baseDir);
  return {
    version: 1,
    lockfile: path.resolve(base, parsed.data.lockfile),
    auditLog: path.resolve(base, parsed.data.auditLog),
    usageDir: path.resolve(base, parsed.data.usageDir),
    revocationDir: path.resolve(base, parsed.data.revocationDir),
    approvalDir: path.resolve(base, parsed.data.approvalDir),
    approvals: approvals.settings,
    ...(taint ? { taint } : {}),
    ...(secretGuard ? { secretGuard } : {}),
    ...(linkGuard ? { linkGuard } : {}),
    authority: parsed.data.authority,
    resources: parsed.data.resources,
    servers: parsed.data.servers.map((s) => {
      if (s.transport === 'http') return s;
      const { env, cwd, identityDir, ...rest } = s;
      const out: StdioServerConfig = { ...rest };
      if (env !== undefined) out.env = env;
      if (cwd !== undefined) out.cwd = cwd;
      if (identityDir !== undefined) out.identityDir = identityDir;
      return out;
    }),
    baseDir: base,
  };
}

export async function loadConfig(file: string): Promise<GatewayConfig> {
  let buf: Buffer;
  try {
    buf = await readFile(file);
  } catch {
    throw new ConfigError(`cannot read config file: ${file}`);
  }
  return parseConfig(buf.toString('utf8'), path.dirname(path.resolve(file)));
}