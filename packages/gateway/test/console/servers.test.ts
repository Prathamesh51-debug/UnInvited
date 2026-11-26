import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServers, writeTextAtomic } from '../../src/console/local/servers.js';
import { ConsoleError } from '../../src/console/types.js';
import type { UpstreamConnector } from '../../src/upstream.js';

let dir: string;
let configPath: string;
let calls: number;

const connector: UpstreamConnector = async () => {
  calls++;
  throw new Error('no upstream in this test');
};

const baseConfig = {
  version: 1,
  lockfile: 'uninvited.lock',
  resources: { files: { read_file: { arg: 'path' } } },
  servers: [
    { alias: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'demo-server@1.0.0'], env: { KEEP: 'me' } },
    { alias: 'web', transport: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'env:WEB_TOKEN' } },
  ],
};

async function write(obj: unknown): Promise<void> {
  await writeFile(configPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}
const read = () => readFile(configPath, 'utf8');
const make = (extra: Parameters<typeof createServers>[0] extends infer D ? Partial<D> : never = {}) =>
  createServers({ configPath, connector, ...extra });

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ConsoleError) return e.code;
    throw e;
  }
  return 'resolved';
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-servers-'));
  configPath = path.join(dir, 'uninvited.config.json');
  calls = 0;
  await write(baseConfig);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('listServers', () => {
  it('returns names and status, never header values, and starts no process', async () => {
    const views = await make().listServers();
    expect(views.map((v) => v.alias)).toEqual(['files', 'web']);
    const web = views[1];
    expect(web?.headerNames).toEqual(['Authorization']);
    expect(web?.status).toBe('unreachable');
    expect(views[0]?.status).toBe('connected');
    expect(JSON.stringify(views)).not.toContain('WEB_TOKEN');
    expect(calls).toBe(1); // the http server only; the stdio server is never connected
  });

  it('shows the current identity id, and the pinned one only when it differs', async () => {
    const [first] = await make().listServers();
    expect(first?.identityId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(first?.pinnedIdentityId).toBeUndefined();

    const other = `sha256:${'a'.repeat(64)}`;
    await writeFile(
      path.join(dir, 'uninvited.lock'),
      JSON.stringify({ version: 1, servers: { files: { identity: { state: 'approved', id: other, approvedAt: '2026-01-01T00:00:00.000Z' }, tools: {} } } }),
      'utf8',
    );
    const [changed] = await make().listServers();
    expect(changed).toMatchObject({ status: 'identity_changed', identityId: first?.identityId, pinnedIdentityId: other });
  });

  it('reports policy_denied for a configured URL the policy refuses', async () => {
    await write({ version: 1, servers: [{ alias: 'web', transport: 'http', url: 'http://example.com/mcp' }] });
    const [v] = await make().listServers();
    expect(v?.status).toBe('policy_denied');
    expect(calls).toBe(0);
  });
});

describe('addHttpServer', () => {
  it('rejects a URL the policy refuses and leaves the file byte-identical', async () => {
    const before = await read();
    for (const url of ['http://example.com/mcp', 'https://user:pw@example.com/', 'ftp://x/']) {
      expect(await codeOf(make().addHttpServer({ alias: 'new', url }))).toBe('policy_denied');
    }
    expect(await codeOf(make().addHttpServer({ alias: 'new', url: 'not a url' }))).toBe('invalid_input');
    expect(await read()).toBe(before);
  });

  it('rejects any header value that is not env:NAME', async () => {
    const before = await read();
    for (const value of ['Bearer abc123', 'env:', 'env:1BAD', 'ENV:X', '']) {
      expect(await codeOf(make().addHttpServer({ alias: 'new', url: 'https://example.com/mcp', headers: { Authorization: value } }))).toBe('header_not_env');
    }
    expect(await read()).toBe(before);
  });

  it('rejects a duplicate alias', async () => {
    const before = await read();
    expect(await codeOf(make().addHttpServer({ alias: 'web', url: 'https://example.com/mcp' }))).toBe('conflict');
    expect(await read()).toBe(before);
  });

  it('writes an env: header, keeps existing entries intact, and leaves no temp file', async () => {
    const view = await make().addHttpServer({ alias: 'remote', url: 'https://example.com/mcp?x=1', headers: { 'X-Api-Key': 'env:REMOTE_KEY' } });
    expect(view).toMatchObject({ alias: 'remote', transport: 'http', target: 'https://example.com/mcp', headerNames: ['X-Api-Key'] });
    const saved = JSON.parse(await read());
    expect(saved.servers[0]).toEqual(baseConfig.servers[0]);
    expect(saved.servers[1]).toEqual(baseConfig.servers[1]);
    expect(saved.servers[2]).toEqual({ alias: 'remote', transport: 'http', url: 'https://example.com/mcp?x=1', headers: { 'X-Api-Key': 'env:REMOTE_KEY' } });
    expect(saved.resources).toEqual(baseConfig.resources);
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('serializes concurrent adds so none is lost', async () => {
    const s = make();
    await Promise.all(['a', 'b', 'c'].map((alias) => s.addHttpServer({ alias, url: `https://example.com/${alias}` })));
    const aliases = JSON.parse(await read()).servers.map((x: { alias: string }) => x.alias);
    expect(aliases).toEqual(expect.arrayContaining(['files', 'web', 'a', 'b', 'c']));
    expect(aliases).toHaveLength(5);
  });

  it('leaves the file and directory unchanged when the rename fails', async () => {
    const before = await read();
    const failing = make({ rename: async () => Promise.reject(Object.assign(new Error('x'), { code: 'EACCES' })) });
    await expect(failing.addHttpServer({ alias: 'new', url: 'https://example.com/mcp' })).rejects.toThrow();
    expect(await read()).toBe(before);
    expect(await readdir(dir)).toEqual(['uninvited.config.json']);
  });
});

describe('writeTextAtomic', () => {
  it('replaces the file through a temp file', async () => {
    await writeTextAtomic(configPath, 'x\n');
    expect(await read()).toBe('x\n');
    expect(await readdir(dir)).toEqual(['uninvited.config.json']);
  });
});

describe('resource mappings', () => {
  it('lists, sets, replaces, and removes mappings, keeping the rest of the config', async () => {
    const m = make();
    expect(await m.listResourceMappings('files')).toEqual([{ alias: 'files', tool: 'read_file', arg: 'path' }]);
    expect(await m.listResourceMappings('web')).toEqual([]);
    expect(await m.setResourceMapping('web', 'fetch', 'url')).toEqual({ alias: 'web', tool: 'fetch', arg: 'url' });
    await m.setResourceMapping('files', 'read_file', 'file');
    const saved = JSON.parse(await read());
    expect(saved.resources).toEqual({ files: { read_file: { arg: 'file' } }, web: { fetch: { arg: 'url' } } });
    expect(saved.servers).toEqual(baseConfig.servers);
    await m.removeResourceMapping('web', 'fetch');
    expect(JSON.parse(await read()).resources).toEqual({ files: { read_file: { arg: 'file' } } });
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(calls).toBe(0);
  });

  it('rejects bad names and unknown aliases without changing the file', async () => {
    const m = make();
    const before = await read();
    expect(await codeOf(m.setResourceMapping('files', 'read_file', 'not valid'))).toBe('invalid_input');
    expect(await codeOf(m.setResourceMapping('files', 'read_file', '1abc'))).toBe('invalid_input');
    expect(await codeOf(m.setResourceMapping('files', 'bad tool', 'path'))).toBe('invalid_input');
    expect(await codeOf(m.setResourceMapping('nope', 'read_file', 'path'))).toBe('not_found');
    expect(await codeOf(m.listResourceMappings('nope'))).toBe('not_found');
    expect(await codeOf(m.removeResourceMapping('nope', 'read_file'))).toBe('not_found');
    expect(await codeOf(m.removeResourceMapping('files', 'other'))).toBe('not_found');
    expect(await read()).toBe(before);
  });
});

describe('removeServer', () => {
  it('drops the server and its resources entry and leaves the lockfile alone', async () => {
    const lockPath = path.join(dir, 'uninvited.lock');
    const lock = '{"servers":{"files":{"identity":{"state":"pending"},"tools":{}}},"version":1}\n';
    await writeFile(lockPath, lock, 'utf8');
    await make().removeServer('files');
    const saved = JSON.parse(await read());
    expect(saved.servers.map((s: { alias: string }) => s.alias)).toEqual(['web']);
    expect(saved.resources).toEqual({});
    expect(await readFile(lockPath, 'utf8')).toBe(lock);
  });

  it('rejects an unknown alias and the last remaining server without writing', async () => {
    const s = make();
    const before = await read();
    expect(await codeOf(s.removeServer('nope'))).toBe('not_found');
    await s.removeServer('files');
    const mid = await read();
    expect(await codeOf(s.removeServer('web'))).toBe('invalid_input');
    expect(await read()).toBe(mid);
    expect(before).not.toBe(mid);
  });
});

describe('stdio propose and confirm', () => {
  const input = { alias: 'extra', command: 'npx', args: ['-y', 'some pkg@1.0.0'] };

  it('propose returns the command line and changes nothing, starting nothing', async () => {
    const before = await read();
    const p = await make().proposeStdioServer(input);
    expect(p.commandLine).toBe('npx -y "some pkg@1.0.0"');
    expect(p.cwd).toBe(dir);
    expect(p.proposalId).toMatch(/^[0-9a-f]{32}$/);
    expect(await read()).toBe(before);
    expect(calls).toBe(0);
  });

  it('propose rejects an invalid stdio entry (no npx, no working directory)', async () => {
    expect(await codeOf(make().proposeStdioServer({ alias: 'x', command: 'node', args: ['s.js'] }))).toBe('invalid_input');
  });

  it('a mismatched command line leaves the file byte-identical, and the exact text then succeeds once', async () => {
    const s = make();
    const before = await read();
    const p = await s.proposeStdioServer(input);
    expect(await codeOf(s.confirmStdioServer(p.proposalId, 'npx -y other'))).toBe('invalid_input');
    expect(await codeOf(s.confirmStdioServer('f'.repeat(32), p.commandLine))).toBe('not_found');
    expect(await read()).toBe(before);

    const view = await s.confirmStdioServer(p.proposalId, p.commandLine);
    expect(view).toMatchObject({ alias: 'extra', transport: 'stdio' });
    const after = await read();
    expect(JSON.parse(after).servers[2]).toEqual({ alias: 'extra', transport: 'stdio', command: 'npx', args: ['-y', 'some pkg@1.0.0'] });
    expect(calls).toBe(0);

    expect(await codeOf(s.confirmStdioServer(p.proposalId, p.commandLine))).toBe('not_found');
    expect(await read()).toBe(after);
  });

  it('rejects an expired proposal', async () => {
    let t = 1_000_000;
    const s = make({ now: () => new Date(t) });
    const p = await s.proposeStdioServer(input);
    t += 11 * 60 * 1000;
    const before = await read();
    expect(await codeOf(s.confirmStdioServer(p.proposalId, p.commandLine))).toBe('not_found');
    expect(await read()).toBe(before);
  });
});

describe('refreshServer', () => {
  it('refuses to start a stdio upstream whose identity is not approved', async () => {
    expect(await codeOf(make().refreshServer('files'))).toBe('identity_not_approved');
    expect(calls).toBe(0);
  });
});
