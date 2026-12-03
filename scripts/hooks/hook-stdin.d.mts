import type { Readable } from 'node:stream';

export function readHookInput(stream: Readable, options?: {
  timeoutMs?: number;
  maxBytes?: number;
}): Promise<string | undefined>;
