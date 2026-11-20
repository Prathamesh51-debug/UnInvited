import type { IncomingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';

export const BODY_LIMIT = 4096;

/** Marker for a request body over the cap; the app answers it with HTTP 413. */
export class BodyTooLargeError extends Error {
  readonly status = 413;
  constructor() {
    super('request body too large');
    this.name = 'BodyTooLargeError';
  }
}

export type BodySource = Readable & { headers: IncomingHttpHeaders };

/**
 * Reads at most `limit` bytes. Over the cap it rejects with BodyTooLargeError, discards the rest of the
 * stream without buffering it, and leaves the socket open so the caller can still send the 413.
 */
export function readBody(req: BodySource, limit: number = BODY_LIMIT): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = req.headers['content-length'];
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const cleanup = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
    };
    const tooLarge = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      chunks.length = 0;
      req.on('error', () => {});
      req.resume();
      reject(new BodyTooLargeError());
    };
    function onData(chunk: Buffer | string): void {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > limit) return tooLarge();
      chunks.push(buf);
    }
    function onEnd(): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    }
    function onError(err: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    }
    function onClose(): void {
      if (settled || req.readableEnded) return;
      settled = true;
      cleanup();
      reject(new Error('request closed before the body ended'));
    }

    if (declared !== undefined && /^[0-9]+$/.test(declared) && Number(declared) > limit) return tooLarge();
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  });
}
