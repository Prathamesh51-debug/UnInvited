import type { ServerResponse } from 'node:http';

const MAX_SSE_PENDING_BYTES = 256 * 1024;

/** Send a frame or close a stream whose pending output would exceed the limit. */
export function writeSseFrame(res: ServerResponse, frame: string): boolean {
  if (res.destroyed || res.writableEnded) return false;
  if (res.writableLength + Buffer.byteLength(frame) > MAX_SSE_PENDING_BYTES) {
    res.destroy();
    return false;
  }
  res.write(frame);
  return true;
}
