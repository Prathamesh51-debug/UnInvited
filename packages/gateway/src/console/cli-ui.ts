// `uninvited ui [--config <path>] [--port <n>]`: starts the loopback console. There is no host option,
// HOST and ALLOWED_HOSTS are never read, and no browser is opened. Stdout gets one line (the one-time
// URL); everything else goes to stderr.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBackend } from './local/local-backend.js';
import { startConsoleServer } from './server.js';

export const DEFAULT_UI_CONFIG = 'uninvited.config.json';

export interface UiIo {
  /** Receives the one listening line; the bin passes it so this module never touches the stdout stream. */
  stdout?: (text: string) => void;
}

export interface UiArgs {
  config: string;
  port: number;
}

const PORT_RE = /^(0|[1-9][0-9]{0,4})$/;

/** Strict: only `--config <path>` and `--port <n>`, each at most once. */
export function parseUiArgs(args: readonly string[]): UiArgs | { error: string } {
  let config = DEFAULT_UI_CONFIG;
  let port = 0;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i] as string;
    if (flag !== '--config' && flag !== '--port') return { error: `unknown argument ${JSON.stringify(flag)}` };
    if (seen.has(flag)) return { error: `${flag} given more than once` };
    seen.add(flag);
    const v = args[i + 1];
    if (v === undefined || v === '' || v.startsWith('--')) {
      return { error: `${flag} needs ${flag === '--config' ? 'a path' : 'a port number'}` };
    }
    i++;
    if (flag === '--config') config = v;
    else {
      if (!PORT_RE.test(v) || Number(v) > 65535) return { error: '--port must be an integer from 0 to 65535' };
      port = Number(v);
    }
  }
  return { config, port };
}

/** Where the built UI lives: `console-ui/` in the package root, beside `dist/` (and `src/` in tests). */
export function defaultAssetsDir(): string {
  return fileURLToPath(new URL('../../console-ui/', import.meta.url));
}

export async function runUi(args: readonly string[], io: UiIo = {}): Promise<number> {
  const parsed = parseUiArgs(args);
  if ('error' in parsed) {
    console.error(`uninvited ui: ${parsed.error}`);
    return 2;
  }
  const configPath = resolve(parsed.config);
  let backend;
  try {
    backend = await createLocalBackend({ configPath });
  } catch {
    // The message can quote file contents, so it is replaced by fixed text.
    console.error(`uninvited ui: cannot load config ${JSON.stringify(configPath)}`);
    return 2;
  }
  let server;
  try {
    server = await startConsoleServer({ backend, assetsDir: defaultAssetsDir(), port: parsed.port });
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    console.error(`uninvited ui: cannot listen${typeof code === 'string' ? ` (${code})` : ''}`);
    return 1;
  }
  const s = server;
  const closed = new Promise<void>((done) => {
    const stop = (): void => {
      s.close().then(done, () => {
        console.error('uninvited ui: close failed');
        done();
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  io.stdout?.(`uninvited console listening on 127.0.0.1:${s.port}, open ${s.url}\n`);
  await closed;
  await backend.live.disconnect().catch(() => undefined);
  return 0;
}
