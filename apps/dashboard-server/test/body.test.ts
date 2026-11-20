import { Readable } from 'node:stream';
import { describe, it, expect } from 'vitest';
import { BodyTooLargeError, readBody, type BodySource } from '../src/body.js';

function source(chunks: Buffer[], headers: Record<string, string> = {}): BodySource {
  return Object.assign(Readable.from(chunks, { objectMode: false }), { headers });
}

describe('readBody', () => {
  it('reads a small body', async () => {
    const body = await readBody(source([Buffer.from('ab'), Buffer.from('cd')]));
    expect(body.toString()).toBe('abcd');
  });

  it('accepts exactly the cap', async () => {
    expect((await readBody(source([Buffer.alloc(4096, 1)]))).length).toBe(4096);
  });

  it('rejects over the cap with a 413 marker', async () => {
    const err = await readBody(source([Buffer.alloc(4000), Buffer.alloc(97)])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BodyTooLargeError);
    expect((err as BodyTooLargeError).status).toBe(413);
  });

  it('rejects early on a declared Content-Length over the cap', async () => {
    const req = source([Buffer.from('x')], { 'content-length': '5000' });
    await expect(readBody(req)).rejects.toBeInstanceOf(BodyTooLargeError);
  });
});
