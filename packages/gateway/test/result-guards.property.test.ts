import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { fingerprintTool, stripHiddenText } from '@uninvited/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { parseConfig } from '../src/config.js';
import { writeLockAtomic } from '../src/lockfile.js';
import type { LockFile } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

const TAG_RE = /[\u{E0000}-\u{E007F}]/u;
const tagStr = fc
  .array(fc.integer({ min: 0xe0001, max: 0xe007e }), { minLength: 1, maxLength: 20 })
  .map((cps) => String.fromCodePoint(...cps));
const plain = fc.stringMatching(/^[A-Za-z ]{0,20}$/);

describe('result guards and fingerprints', () => {
  // Feature: response-guards, Property 13: Fingerprints use the original definition
  it('Property 13: Fingerprints use the original definition', async () => {
    // Validates: Requirements 7.2, 7.3
    await fc.assert(
      fc.asyncProperty(plain, tagStr, plain, tagStr, async (head, tagsA, tail, tagsB) => {
        const description = `Echo ${head}${tagsA}${tail}`;
        const propDesc = `text${tagsB}`;
        const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-rg-'));
        let agent: Client | undefined;
        const connector: UpstreamConnector = async () => {
          const s = new McpServer({ name: 'up', version: '1' });
          s.registerTool(
            'echo',
            { description, inputSchema: z.object({ text: z.string().describe(propDesc) }) },
            async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }),
          );
          const [a, b] = InMemoryTransport.createLinkedPair();
          await s.connect(b);
          return a;
        };
        const config = parseConfig(
          JSON.stringify({
            version: 1,
            authority: 'off',
            lockfile: 'uninvited.lock',
            auditLog: 'audit.jsonl',
            servers: [{ alias: 'up', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
          }),
          dir,
        );
        const gateway = createGateway({ config, connector });
        try {
          await mkdir(path.join(dir, 'srv'));
          await writeFile(path.join(dir, 'srv', 'x.mjs'), 'export {};\n');
          const id = await resolveIdentity(config.servers[0]!, config.baseDir);
          if (!id.ok) throw new Error('identity');
          const direct = new Client({ name: 't', version: '0' });
          await direct.connect(await connector(config.servers[0]!, dir));
          const original = await listAllTools(direct);
          await direct.close();
          const originalFp = fingerprintTool(original[0]!);
          await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'up', id.id, original, undefined, new Date()));

          await gateway.start();
          const [a, b] = InMemoryTransport.createLinkedPair();
          await gateway.connect(b);
          agent = new Client({ name: 'agent', version: '0' });
          await agent.connect(a);
          const { tools } = await agent.listTools();

          // The tool is still approved (the pin saw the original) and the agent's copy has no tag characters.
          expect(tools.map((t) => t.name)).toEqual(['up__echo']);
          const listed = JSON.stringify(tools[0]);
          expect(TAG_RE.test(listed)).toBe(false);
          expect(tools[0]!.description).toBe(stripHiddenText(description));

          const lock = JSON.parse(await readFile(config.lockfile, 'utf8')) as LockFile;
          const pin = lock.servers['up']!.tools['echo']!;
          expect(pin.state).toBe('approved');
          expect(pin).toMatchObject({ fingerprint: originalFp });
          // A fingerprint of the stripped copy would differ, so the guard did not feed the pin.
          expect(fingerprintTool({ ...original[0]!, description: stripHiddenText(description) })).not.toBe(originalFp);
        } finally {
          await agent?.close();
          await gateway.close();
          await rm(dir, { recursive: true, force: true });
        }
      }),
    );
  }, 180_000);
});
