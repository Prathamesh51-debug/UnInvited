import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { defaultKeyDir } from '@uninvited/authority';
import { resolve } from 'node:path';
import { setupAuthority } from './authority-check.js';
import { ConfigError, loadConfig } from './config.js';
import { createGateway } from './proxy.js';

export const DEFAULT_CONFIG = 'uninvited.config.json';

/** Parses `[--config <path>] [--key-dir <path>]`. Returns an error message for anything else. */
export function parseServeArgs(args: readonly string[]): { config: string; keyDir?: string } | { error: string } {
  let config = DEFAULT_CONFIG;
  let keyDir: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config') {
      const value = args[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        return { error: '--config needs a path' };
      }
      config = value;
      i++;
    } else if (args[i] === '--key-dir') {
      const value = args[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        return { error: '--key-dir needs a path' };
      }
      keyDir = value;
      i++;
    } else {
      return { error: `unknown argument ${JSON.stringify(args[i])}` };
    }
  }
  return keyDir === undefined ? { config } : { config, keyDir };
}

/**
 * Runs the gateway on stdio until the agent disconnects or a signal arrives.
 * Stdout carries only JSON-RPC, so diagnostics use console.error.
 */
export async function runServe(args: readonly string[]): Promise<number> {
  const parsed = parseServeArgs(args);
  if ('error' in parsed) {
    console.error(`uninvited serve: ${parsed.error}`);
    return 2;
  }
  let gateway;
  try {
    const config = await loadConfig(resolve(parsed.config));
    const authority = await setupAuthority(config, {
      env: process.env,
      keyDir: parsed.keyDir === undefined ? defaultKeyDir() : resolve(parsed.keyDir),
    });
    gateway = createGateway(authority === undefined ? { config } : { config, authority: authority.check });
    await gateway.start();
  } catch (e) {
    const message = e instanceof ConfigError ? e.message : e instanceof Error ? e.message : 'unknown error';
    console.error(`uninvited serve: ${message}`);
    return 1;
  }
  const gw = gateway;
  const closed = new Promise<void>((done) => {
    const stop = (): void => {
      gw.close().then(done, (e: unknown) => {
        console.error(`uninvited serve: close failed: ${e instanceof Error ? e.message : 'unknown error'}`);
        done();
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    process.stdin.once('end', stop);
  });
  try {
    await gw.connect(new StdioServerTransport());
  } catch (e) {
    console.error(`uninvited serve: ${e instanceof Error ? e.message : 'unknown error'}`);
    return 1;
  }
  console.error('uninvited: gateway ready on stdio');
  await closed;
  return 0;
}
