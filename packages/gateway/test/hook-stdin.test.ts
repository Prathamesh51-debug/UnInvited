import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { readHookInput } from '../../../scripts/hooks/hook-stdin.mjs';

describe('hook stdin', () => {
  it('reads split UTF-8 input and detaches listeners after completion', async () => {
    const pipe = new PassThrough();
    const text = Buffer.from('{"name":"café"}');
    const input = readHookInput(pipe);
    pipe.write(text.subarray(0, 13));
    pipe.end(text.subarray(13));
    expect(await input).toBe(text.toString());
    expect(pipe.listenerCount('data')).toBe(0);
    expect(pipe.listenerCount('end')).toBe(0);
    expect(pipe.listenerCount('error')).toBe(0);
  });

  it('stops reading a pipe that stays open after the deadline', async () => {
    const pipe = new PassThrough();
    const input = readHookInput(pipe, { timeoutMs: 5 });
    pipe.write('ordinary event');
    expect(await input).toBeUndefined();
    expect(pipe.listenerCount('data')).toBe(0);
    expect(pipe.isPaused()).toBe(true);
    pipe.destroy();
  });

  it('bounds queued input even if the sender keeps the pipe open', async () => {
    const pipe = new PassThrough();
    const input = readHookInput(pipe, { maxBytes: 10 });
    pipe.write('ordinary event');
    expect(await input).toBeUndefined();
    expect(pipe.listenerCount('data')).toBe(0);
    pipe.destroy();
  });
});
