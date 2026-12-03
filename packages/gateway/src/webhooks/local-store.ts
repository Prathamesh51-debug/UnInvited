/**
 * Local webhook storage: `<baseDir>/.uninvited/webhooks.json`.
 *
 * - The file holds definitions and each webhook's secret, so it is owner-only (0600 on POSIX, an ACL
 *   limited to the current user on Windows). The temp file is restricted before any byte is written.
 * - Writes are temp-file-then-rename with a short retry for transient Windows rename errors.
 * - The count is bounded. An unreadable or malformed file is an error, never an empty list.
 * - The plaintext secret is returned only by `create`; `list` returns views without it.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import * as z from 'zod/v4';
import { withMutex } from '../console/local/ports.js';
import { withFileLock } from '../file-lock.js';
import { WEBHOOK_EVENT_TYPES, WEBHOOK_FORMATS } from './types.js';
import type { CreatedWebhook, WebhookDefinition, WebhookEventType, WebhookFormat, WebhookView } from './types.js';

export const MAX_LOCAL_WEBHOOKS = 20;

export type WebhookStoreErrorCode = 'unreadable' | 'limit' | 'invalid_input' | 'write_failed';

export class WebhookStoreError extends Error {
  readonly code: WebhookStoreErrorCode;
  constructor(code: WebhookStoreErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.code = code;
    this.name = 'WebhookStoreError';
  }
}

const DefinitionSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  url: z.string().min(1),
  format: z.enum(WEBHOOK_FORMATS),
  subscribedTypes: z.array(z.enum(WEBHOOK_EVENT_TYPES)),
  secretSealed: z.string().min(1),
  createdAtMs: z.number().int().nonnegative(),
  disabledAtMs: z.number().int().nonnegative().optional(),
});
const FileSchema = z.object({ version: z.literal(1), webhooks: z.array(DefinitionSchema) });

export interface CreateLocalWebhook {
  url: string;
  format: WebhookFormat;
  subscribedTypes: readonly WebhookEventType[];
}

export interface LocalWebhookStoreOptions {
  baseDir: string;
  maxWebhooks?: number;
  now?: () => number;
  /** Test seam; defaults to `fs.rename`. */
  rename?: (from: string, to: string) => Promise<void>;
  /** Test seam; defaults to 0600 / current-user ACL. */
  restrict?: (file: string) => Promise<void>;
}

export interface LocalWebhookStore {
  /** Views only; never the secret. */
  list(): Promise<WebhookView[]>;
  /** Full definitions including the secret, for the dispatcher. Not for any response body. */
  listDefinitions(): Promise<WebhookDefinition[]>;
  /** Generates the secret and returns it once. */
  create(input: CreateLocalWebhook): Promise<CreatedWebhook>;
  /** True if a webhook was removed. */
  remove(id: string): Promise<boolean>;
  /**
   * Sets `disabledAtMs` (once; an existing value is kept) under the same mutex as create/remove.
   * True if the file changed; false if the id is unknown or already disabled.
   */
  markDisabled(id: string, atMs: number): Promise<boolean>;
  /** Absolute path of the backing file (for change detection). */
  readonly filePath: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

async function restrictFile(file: string): Promise<void> {
  if (process.platform === 'win32') {
    const user = (await run('whoami', [])).trim();
    if (user === '') throw new Error('empty user');
    await run('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`]);
  } else {
    await chmod(file, 0o600);
  }
}

export function toView(def: WebhookDefinition): WebhookView {
  const { secretSealed: _secret, ...view } = def;
  return { ...view, subscribedTypes: [...view.subscribedTypes] };
}

export function createLocalWebhookStore(opts: LocalWebhookStoreOptions): LocalWebhookStore {
  const dir = path.join(opts.baseDir, '.uninvited');
  const file = path.join(dir, 'webhooks.json');
  const max = opts.maxWebhooks ?? MAX_LOCAL_WEBHOOKS;
  const now = opts.now ?? Date.now;
  const doRename = opts.rename ?? rename;
  const restrict = opts.restrict ?? restrictFile;
  const lockKey = `webhooks:${path.resolve(file)}`;

  function mutate<T>(action: () => Promise<T>): Promise<T> {
    return withMutex(lockKey, async () => {
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        return await withFileLock(file, action);
      } catch (error) {
        if (error instanceof WebhookStoreError) throw error;
        throw new WebhookStoreError('write_failed', { cause: error });
      }
    });
  }

  async function load(): Promise<WebhookDefinition[]> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new WebhookStoreError('unreadable', { cause: e });
    }
    const parsed = FileSchema.safeParse(safeJson(text));
    if (!parsed.success) throw new WebhookStoreError('unreadable');
    return parsed.data.webhooks as WebhookDefinition[];
  }

  async function save(webhooks: readonly WebhookDefinition[]): Promise<void> {
    const text = `${JSON.stringify({ version: 1, webhooks }, null, 2)}\n`;
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await mkdir(dir, { recursive: true });
      const fh = await open(tmp, 'wx', 0o600);
      try {
        // Restrict before any secret byte is written; the rename keeps the ACL.
        await restrict(tmp);
        await fh.writeFile(text, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }
      for (let attempt = 0; ; attempt++) {
        try {
          await doRename(tmp, file);
          return;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
            await sleep(50 * (attempt + 1));
            continue;
          }
          throw e;
        }
      }
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw new WebhookStoreError('write_failed', { cause: e });
    }
  }

  return {
    filePath: path.resolve(file),
    markDisabled(id, atMs) {
      return mutate(async () => {
        const current = await load();
        const target = current.find((w) => w.id === id);
        if (target === undefined || target.disabledAtMs !== undefined) return false;
        await save(current.map((w) => (w.id === id ? { ...w, disabledAtMs: Math.max(0, Math.floor(atMs)) } : w)));
        return true;
      });
    },
    async list() {
      return (await load()).map(toView);
    },
    async listDefinitions() {
      return load();
    },
    create(input) {
      return mutate(async () => {
        if (input.url.length === 0 || input.url.includes('\0')) throw new WebhookStoreError('invalid_input');
        if (!(WEBHOOK_FORMATS as readonly string[]).includes(input.format)) throw new WebhookStoreError('invalid_input');
        if (input.subscribedTypes.some((t) => !(WEBHOOK_EVENT_TYPES as readonly string[]).includes(t))) {
          throw new WebhookStoreError('invalid_input');
        }
        const current = await load();
        if (current.length >= max) throw new WebhookStoreError('limit');
        const secret = `whsec_${randomBytes(32).toString('base64url')}`;
        const def: WebhookDefinition = {
          id: randomBytes(16).toString('hex'),
          url: input.url,
          format: input.format,
          subscribedTypes: [...new Set(input.subscribedTypes)],
          secretSealed: secret,
          createdAtMs: now(),
        };
        await save([...current, def]);
        return { webhook: toView(def), secret };
      });
    },
    remove(id) {
      return mutate(async () => {
        const current = await load();
        const next = current.filter((w) => w.id !== id);
        if (next.length === current.length) return false;
        await save(next);
        return true;
      });
    },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
