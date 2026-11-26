import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { createToolsModule } from '../../src/console/local/tools.js';
import type { ToolsModule } from '../../src/console/local/tools.js';
import { ConsoleError } from '../../src/console/types.js';
import type { UpstreamConnector } from '../../src/upstream.js';

let dir: string;
let lockPath: string;
let changed: boolean;
let launches: number;
let mod: ToolsModule;

const connector: UpstreamConnector = async () => {
  launches += 1;
  const handle = await createCryptFilesServer();
  if (changed) handle.triggerDescriptionChange();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function lockText(): Promise<string | undefined> {
  try {
    return await readFile(lockPath, 'utf8');
  } catch {
    return undefined;
  }
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ConsoleError) return e.code;
    throw e;
  }
  return 'none';
}

async function identityId(): Promise<string> {
  const { resolveIdentity } = await import('../../src/upstream.js');
  const cfg = await loadConfig(path.join(dir, 'uninvited.config.json'));
  const out = await resolveIdentity(cfg.servers[0]!, cfg.baseDir, connector);
  if (!out.ok) throw new Error('identity');
  return out.id;
}

beforeEach(async () => {
  launches = 0;
  changed = false;
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-console-tools-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  lockPath = path.join(dir, 'uninvited.lock');
  const configPath = path.join(dir, 'uninvited.config.json');
  await writeFile(
    configPath,
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
  );
  mod = createToolsModule({ loadConfig: () => loadConfig(configPath), connector });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('console tools', () => {
  it('unapproved identity lists no tools and starts no upstream', async () => {
    expect(await mod.listTools('crypt')).toEqual([]);
    expect(launches).toBe(0);
    expect(await code(mod.approveTool('crypt', 'read_file', 'sha256:' + '0'.repeat(64)))).toBe('identity_not_approved');
    expect(await lockText()).toBeUndefined();
  });

  it('unknown alias is refused', async () => {
    expect(await code(mod.listTools('nope'))).toBe('policy_denied');
  });

  it('identity approval needs the id the user saw', async () => {
    expect(await code(mod.approveIdentity('crypt', 'sha256:' + '1'.repeat(64)))).toBe('changed_since_viewed');
    expect(await lockText()).toBeUndefined();
    await mod.approveIdentity('crypt', await identityId());
    expect(await lockText()).toContain('"approved"');
  });

  it('shows new, approved, and changed states with a diff', async () => {
    await mod.approveIdentity('crypt', await identityId());
    const fresh = await mod.listTools('crypt');
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((t) => t.state === 'new' && t.pinned === undefined)).toBe(true);

    const read = fresh.find((t) => t.name === 'read_file')!;
    const approved = await mod.approveTool('crypt', 'read_file', read.fingerprint);
    expect(approved).toMatchObject({ name: 'read_file', state: 'approved', pinned: read.fingerprint });
    const after = await mod.listTools('crypt');
    expect(after.find((t) => t.name === 'read_file')!.state).toBe('approved');
    expect(after.filter((t) => t.name !== 'read_file').every((t) => t.state === 'new')).toBe(true);

    changed = true;
    const drift = (await mod.listTools('crypt')).find((t) => t.name === 'read_file')!;
    expect(drift.state).toBe('changed');
    expect(drift.pinned).toBe(read.fingerprint);
    expect(drift.fingerprint).not.toBe(read.fingerprint);
    expect(drift.diff?.some((d) => d.field === 'description')).toBe(true);
    expect(drift.diff!.every((d) => d.before.length <= 203 && d.after.length <= 203)).toBe(true);
  });

  it('changed_since_viewed writes nothing and approves nothing', async () => {
    await mod.approveIdentity('crypt', await identityId());
    const seen = (await mod.listTools('crypt')).find((t) => t.name === 'read_file')!;
    const before = await lockText();
    changed = true; // the tool changes between list and approve
    expect(await code(mod.approveTool('crypt', 'read_file', seen.fingerprint))).toBe('changed_since_viewed');
    expect(await code(mod.approveTool('crypt', 'missing_tool', seen.fingerprint))).toBe('changed_since_viewed');
    expect(await lockText()).toBe(before);
  });

  it('approving one tool approves only that fingerprint', async () => {
    await mod.approveIdentity('crypt', await identityId());
    const tools = await mod.listTools('crypt');
    const read = tools.find((t) => t.name === 'read_file')!;
    await mod.approveTool('crypt', 'read_file', read.fingerprint);
    const lock = JSON.parse((await lockText())!) as { servers: { crypt: { tools: Record<string, { fingerprint: string }> } } };
    expect(Object.keys(lock.servers.crypt.tools)).toEqual(['read_file']);
    expect(lock.servers.crypt.tools['read_file']!.fingerprint).toBe(read.fingerprint);
  });
});
