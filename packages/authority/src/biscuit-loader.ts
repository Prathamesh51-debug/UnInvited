export type BiscuitModule = typeof import('@biscuit-auth/biscuit-wasm');

export class LoaderError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LoaderError';
  }
}

export type BiscuitImporter = () => Promise<BiscuitModule>;

const defaultImporter: BiscuitImporter = () => import('@biscuit-auth/biscuit-wasm');

/**
 * Runs `importer` with console.log and process.stdout.write redirected to stderr,
 * so Biscuit's start-up output cannot reach a JSON-RPC stdout stream. Not cached.
 */
export async function importWithRedirect(importer: BiscuitImporter): Promise<BiscuitModule> {
  const originalLog = console.log;
  const originalWrite = process.stdout.write;
  const toStderr = (...args: unknown[]): boolean =>
    (process.stderr.write as (...a: unknown[]) => boolean)(...args);
  try {
    console.log = (...args: unknown[]): void => {
      process.stderr.write(`${args.map(String).join(' ')}\n`);
    };
    process.stdout.write = toStderr as typeof process.stdout.write;
    return await importer();
  } catch (error) {
    throw new LoaderError('failed to load the Biscuit module', { cause: error });
  } finally {
    console.log = originalLog;
    process.stdout.write = originalWrite;
  }
}

let cached: Promise<BiscuitModule> | undefined;

export function loadBiscuit(): Promise<BiscuitModule> {
  cached ??= importWithRedirect(defaultImporter);
  return cached;
}
