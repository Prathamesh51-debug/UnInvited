/**
 * LocalBackend invitations: create, narrow, list with status, revoke.
 *
 * - Root invitations are built only through `buildInvitation` (shared with the CLI).
 * - The registry (`invitations.json`) holds metadata and revocation ids, never token text.
 * - `tokens.json` holds token text only for invitations the user chose to keep, with owner-only permissions.
 * - The root private key stays inside `createInvitationService`; no return value or message carries it.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, open, rename, rm } from 'node:fs/promises';
import * as z from 'zod/v4';
import { InvitationError } from '@uninvited/authority';
import type { ArgConstraint, Authority, Invitation, NarrowSpec } from '@uninvited/authority';
import { SpecInputError, buildInvitation, normalizeToolKey, parseArgConstraints, parseExpires, parseFingerprintPairs, parseMaxCalls, parseWindow } from '../../invitation-spec.js';
import type { RuleSpec } from '../../invitation-spec.js';
import type { RevocationStore } from '../../revocation-store.js';
import { ConsoleError } from '../types.js';
import { createFileKeyPort, createFileRegistryPort } from './ports.js';
import type { KeyPort, RegistryPort } from './ports.js';
import type {
  CreateInvitation,
  CreatedInvitation,
  ErrorCode,
  InvitationRuleSummary,
  InvitationView,
  NarrowInvitation,
} from '../types.js';

export interface InvitationServiceOptions {
  authority: Authority;
  /** Root key directory (default is chosen by the caller; tests pass a temp directory). */
  keyDir?: string;
  /** Where the root key comes from. Default: the key directory `keyDir`. */
  key?: KeyPort;
  /** Directory for `invitations.json` and `tokens.json`. */
  registryDir?: string;
  /** Where registry and kept-token text is stored. Default: files in `registryDir`. */
  registry?: RegistryPort;
  revocationStore: RevocationStore;
  now?: () => Date;
}

export interface RegisteredBudget {
  invitationId: string;
  revocationId: string;
  maxCalls: number;
}

export interface InvitationService {
  list(): Promise<InvitationView[]>;
  create(input: CreateInvitation): Promise<CreatedInvitation>;
  narrow(input: NarrowInvitation): Promise<CreatedInvitation>;
  revoke(id: string): Promise<InvitationView>;
  /** Every registered block budget, for usage reads. */
  budgets(): Promise<RegisteredBudget[]>;
}

export const REGISTRY_FILE = 'invitations.json';
export const TOKENS_FILE = 'tokens.json';

const ArgSchema = z.object({
  arg: z.string(),
  oneOf: z.array(z.string()).optional(),
  suffix: z.string().optional(),
});

const RecordSchema = z.object({
  id: z.string(),
  label: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  tools: z.array(z.string()),
  prefixes: z.array(z.string()),
  rules: z.object({
    args: z.array(ArgSchema),
    window: z.object({ startMinute: z.number(), endMinute: z.number() }).optional(),
    maxCalls: z.number().optional(),
    once: z.boolean().optional(),
    session: z.string().optional(),
    fingerprints: z.record(z.string(), z.string()).optional(),
  }),
  parentId: z.string().optional(),
  revocationIds: z.array(z.string()),
  budgets: z.array(z.object({ revocationId: z.string(), maxCalls: z.number() })),
  tokenKept: z.boolean(),
});
type InvitationRecord = z.infer<typeof RecordSchema>;

const RegistrySchema = z.object({ version: z.literal(1), items: z.array(RecordSchema) });
const TokensSchema = z.object({ version: z.literal(1), tokens: z.record(z.string(), z.string()) });
type Registry = z.infer<typeof RegistrySchema>;
type Tokens = z.infer<typeof TokensSchema>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

/** Same approach as the key store: 0600 on POSIX, an ACL limited to the current user on Windows. */
async function restrictFile(file: string): Promise<void> {
  if (process.platform === 'win32') {
    const user = (await run('whoami', [])).trim();
    if (user === '') throw new Error('empty user');
    await run('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`]);
  } else {
    await chmod(file, 0o600);
  }
}

async function writeAtomic(file: string, text: string, ownerOnly: boolean): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fh = await open(tmp, 'wx', 0o600);
    try {
      // Restrict before any secret byte is written; the rename keeps the ACL.
      if (ownerOnly) await restrictFile(tmp);
      await fh.writeFile(text, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, file);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY')) {
          await sleep(50);
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

async function readJson<T>(read: () => Promise<string | undefined>, schema: z.ZodType<T>, empty: T): Promise<T> {
  let text: string | undefined;
  try {
    text = await read();
  } catch {
    throw new ConsoleError('registry_unreadable', 500);
  }
  if (text === undefined) return empty;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error('invalid');
    return parsed.data;
  } catch {
    throw new ConsoleError('registry_unreadable', 500);
  }
}

/** Maps the shared validators' input errors to a closed console code. */
function mapped<T>(code: ErrorCode, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof SpecInputError) throw new ConsoleError(code, 400);
    throw e;
  }
}

function parseRules(
  input: { args?: CreateInvitation['args']; window?: string; maxCalls?: number; once?: boolean },
): { rules: RuleSpec; argConstraints: ArgConstraint[] | undefined } {
  const exact: string[] = [];
  const suffixes: string[] = [];
  for (const c of input.args ?? []) {
    if (c.arg.includes('=') || ((c.oneOf?.length ?? 0) === 0 && c.suffix === undefined)) throw new ConsoleError('arg_invalid', 400);
    for (const v of c.oneOf ?? []) exact.push(`${c.arg}=${v}`);
    if (c.suffix !== undefined) suffixes.push(`${c.arg}=${c.suffix}`);
  }
  const argConstraints = mapped('arg_invalid', () => parseArgConstraints(exact, suffixes));
  const window = input.window === undefined ? undefined : mapped('window_invalid', () => parseWindow(input.window!));
  if (input.once === true && input.maxCalls !== undefined) throw new ConsoleError('budget_invalid', 400);
  const maxCalls = input.maxCalls === undefined ? undefined : mapped('budget_invalid', () => parseMaxCalls(String(input.maxCalls)));
  const rules: RuleSpec = {
    ...(argConstraints === undefined ? {} : { argConstraints }),
    ...(window === undefined ? {} : { window }),
    ...(maxCalls === undefined ? {} : { maxCalls }),
    ...(input.once === true ? { once: true } : {}),
  };
  return { rules, argConstraints };
}

function ruleSummary(
  rules: RuleSpec,
  extra: { session?: string | undefined; fingerprints?: Record<string, string> | undefined },
): InvitationRuleSummary {
  return {
    args: (rules.argConstraints ?? []).map((c) => ({
      arg: c.arg,
      ...(c.oneOf === undefined ? {} : { oneOf: [...c.oneOf] }),
      ...(c.suffix === undefined ? {} : { suffix: c.suffix }),
    })),
    ...(rules.window === undefined ? {} : { window: rules.window }),
    ...(rules.maxCalls === undefined ? {} : { maxCalls: rules.maxCalls }),
    ...(rules.once === true ? { once: true } : {}),
    ...(extra.session === undefined ? {} : { session: extra.session }),
    ...(extra.fingerprints === undefined ? {} : { fingerprints: extra.fingerprints }),
  };
}

function checkLabel(label: string): void {
  // eslint-disable-next-line no-control-regex
  if (label.trim() === '' || label.length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(label)) throw new ConsoleError('spec_empty', 400);
}

function authorityError(e: unknown): never {
  if (e instanceof InvitationError) throw new ConsoleError(e.code, 400);
  throw e;
}

export function createInvitationService(opts: InvitationServiceOptions): InvitationService {
  const { authority, revocationStore } = opts;
  const now = opts.now ?? (() => new Date());
  if ((opts.key === undefined && opts.keyDir === undefined) || (opts.registry === undefined && opts.registryDir === undefined)) {
    throw new TypeError('createInvitationService needs keyDir or key, and registryDir or registry');
  }
  const keys = opts.key ?? createFileKeyPort(authority, opts.keyDir!);
  const store =
    opts.registry ??
    createFileRegistryPort({ registryDir: opts.registryDir!, writeFile: writeAtomic, registryFile: REGISTRY_FILE, tokensFile: TOKENS_FILE });

  // Registry writers run one at a time inside this process.
  let tail: Promise<unknown> = Promise.resolve();
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = tail.then(fn, fn);
    tail = next.catch(() => {});
    return next;
  }

  const loadRegistry = () => readJson<Registry>(() => store.readRegistry(), RegistrySchema, { version: 1, items: [] });
  const loadTokens = () => readJson<Tokens>(() => store.readTokens(), TokensSchema, { version: 1, tokens: {} });

  async function statusOf(r: InvitationRecord): Promise<InvitationView['status']> {
    // Any revoked block id in the chain revokes the token (the chain includes every ancestor's ids).
    const flags = await Promise.all(r.revocationIds.map((id) => revocationStore.isRevoked(id)));
    if (flags.some(Boolean)) return 'revoked';
    return new Date(r.expiresAt).getTime() <= now().getTime() ? 'expired' : 'active';
  }

  async function view(r: InvitationRecord): Promise<InvitationView> {
    return {
      id: r.id,
      label: r.label,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      tools: [...r.tools],
      prefixes: [...r.prefixes],
      rules: r.rules,
      ...(r.parentId === undefined ? {} : { parentId: r.parentId }),
      revocationIds: [...r.revocationIds],
      status: await statusOf(r),
      tokenKept: r.tokenKept,
    };
  }

  function budgetsOf(token: Invitation): Array<{ revocationId: string; maxCalls: number }> {
    try {
      return authority
        .blockBudgets(token)
        .filter((b) => b.maxCalls !== undefined)
        .map((b) => ({ revocationId: b.revocationId, maxCalls: b.maxCalls! }));
    } catch (e) {
      return authorityError(e);
    }
  }

  /** Persists a new record (and its kept token) and returns the creation response. */
  async function persist(record: InvitationRecord, token: Invitation, keep: boolean): Promise<CreatedInvitation> {
    const text = authority.serialize(token);
    await exclusive(async () => {
      const registry = await loadRegistry();
      const tokens = keep ? await loadTokens() : undefined;
      if (keep && tokens !== undefined) {
        tokens.tokens[record.id] = text;
        try {
          await store.writeTokens(`${JSON.stringify(tokens)}\n`);
        } catch {
          // The file could not be protected or written; nothing is registered.
          throw new ConsoleError('registry_unreadable', 500);
        }
      }
      try {
        registry.items.push(record);
        await store.writeRegistry(`${JSON.stringify(registry)}\n`);
      } catch (e) {
        if (keep && tokens !== undefined) {
          delete tokens.tokens[record.id];
          await store.writeTokens(`${JSON.stringify(tokens)}\n`).catch(() => {});
        }
        throw e;
      }
    });
    return { view: await view(record), token: text };
  }

  function newId(): string {
    return randomBytes(8).toString('hex');
  }

  return {
    async list() {
      const registry = await loadRegistry();
      return Promise.all(registry.items.map(view));
    },

    async budgets() {
      const registry = await loadRegistry();
      return registry.items.flatMap((r) => r.budgets.map((b) => ({ invitationId: r.id, ...b })));
    },

    async create(input) {
      checkLabel(input.label);
      const toolKeys = mapped('tools_invalid', () => input.tools.map(normalizeToolKey));
      const at = now();
      const expiresAt = mapped('expiry_invalid', () => parseExpires(input.expires, at));
      const { rules, argConstraints } = parseRules(input);
      const fingerprints = input.fingerprints === undefined
        ? undefined
        : mapped('fingerprint_invalid', () =>
            parseFingerprintPairs(Object.entries(input.fingerprints!).map(([k, v]) => `${k}=${v}`)));

      let privateKey;
      try {
        privateKey = await keys.privateKey();
      } catch {
        throw new ConsoleError('key_unavailable', 500);
      }

      let token: Invitation;
      try {
        token = buildInvitation(
          authority,
          privateKey,
          {
            tools: toolKeys,
            resourcePrefixes: input.prefixes,
            expiresAt,
            ...(input.session === undefined ? {} : { session: input.session }),
            ...(fingerprints === undefined ? {} : { fingerprints }),
          },
          rules,
        );
      } catch (e) {
        return authorityError(e);
      }

      const keep = input.keepToken === true;
      const record: InvitationRecord = {
        id: newId(),
        label: input.label,
        createdAt: at.toISOString(),
        expiresAt: expiresAt.toISOString(),
        tools: [...toolKeys],
        prefixes: [...input.prefixes],
        rules: ruleSummary({ ...rules, ...(argConstraints === undefined ? {} : { argConstraints }) }, { session: input.session, fingerprints }),
        revocationIds: [...token.revocationIds],
        budgets: budgetsOf(token),
        tokenKept: keep,
      };
      return persist(record, token, keep);
    },

    async narrow(input) {
      checkLabel(input.label);
      const toolKeys = input.tools === undefined ? undefined : mapped('tools_invalid', () => input.tools!.map(normalizeToolKey));
      const at = now();
      const registry = await loadRegistry();
      const parent = registry.items.find((r) => r.id === input.parentId);
      if (parent === undefined) throw new ConsoleError('not_found', 404);

      let parentText = input.token;
      if (parentText === undefined) {
        if (!parent.tokenKept) throw new ConsoleError('token_invalid', 400);
        const tokens = await loadTokens();
        parentText = tokens.tokens[parent.id];
        if (parentText === undefined) throw new ConsoleError('registry_unreadable', 500);
      }

      let publicKey;
      try {
        publicKey = await keys.publicKey();
      } catch {
        throw new ConsoleError('key_unavailable', 500);
      }
      let parentToken: Invitation;
      try {
        parentToken = authority.parse(parentText, publicKey);
      } catch {
        throw new ConsoleError('token_invalid', 400);
      }
      // The supplied text must be the registered parent, not some other token.
      if (parentToken.revocationId !== parent.revocationIds[parent.revocationIds.length - 1]) {
        throw new ConsoleError('token_invalid', 400);
      }

      const expiresAt = input.expires === undefined ? undefined : mapped('expiry_invalid', () => parseExpires(input.expires!, at));
      const { rules, argConstraints } = parseRules(input);
      const spec: NarrowSpec = {
        ...(toolKeys === undefined ? {} : { tools: toolKeys }),
        ...(input.prefixes === undefined ? {} : { resourcePrefixes: input.prefixes }),
        ...(expiresAt === undefined ? {} : { expiresAt }),
        ...(input.session === undefined ? {} : { session: input.session }),
        ...rules,
      };
      let child: Invitation;
      try {
        child = authority.narrow(parentToken, spec);
      } catch (e) {
        return authorityError(e);
      }

      const parentExpiry = new Date(parent.expiresAt);
      const keep = input.keepToken === true;
      const mergedArgs = [...parent.rules.args, ...(argConstraints ?? []).map((c) => ({
        arg: c.arg,
        ...(c.oneOf === undefined ? {} : { oneOf: [...c.oneOf] }),
        ...(c.suffix === undefined ? {} : { suffix: c.suffix }),
      }))];
      const maxCalls = [parent.rules.maxCalls, rules.maxCalls, rules.once === true ? 1 : undefined]
        .filter((n): n is number => n !== undefined);
      const summary: InvitationRuleSummary = {
        args: mergedArgs,
        ...((rules.window ?? parent.rules.window) === undefined ? {} : { window: (rules.window ?? parent.rules.window)! }),
        ...(maxCalls.length === 0 ? {} : { maxCalls: Math.min(...maxCalls) }),
        ...(rules.once === true || parent.rules.once === true ? { once: true } : {}),
        ...((input.session ?? parent.rules.session) === undefined ? {} : { session: (input.session ?? parent.rules.session)! }),
        ...(parent.rules.fingerprints === undefined ? {} : { fingerprints: parent.rules.fingerprints }),
      };
      const record: InvitationRecord = {
        id: newId(),
        label: input.label,
        createdAt: at.toISOString(),
        expiresAt: (expiresAt !== undefined && expiresAt < parentExpiry ? expiresAt : parentExpiry).toISOString(),
        tools: toolKeys === undefined ? [...parent.tools] : [...toolKeys],
        prefixes: input.prefixes === undefined ? [...parent.prefixes] : [...input.prefixes],
        rules: summary,
        parentId: parent.id,
        revocationIds: [...child.revocationIds],
        budgets: budgetsOf(child),
        tokenKept: keep,
      };
      return persist(record, child, keep);
    },

    async revoke(id) {
      const registry = await loadRegistry();
      const record = registry.items.find((r) => r.id === id);
      if (record === undefined) throw new ConsoleError('not_found', 404);
      const last = record.revocationIds[record.revocationIds.length - 1];
      if (last === undefined) throw new ConsoleError('token_invalid', 400);
      // A failed write throws a plain error (500), and the status stays as it was.
      await revocationStore.revoke(last);
      return view(record);
    },
  };
}
