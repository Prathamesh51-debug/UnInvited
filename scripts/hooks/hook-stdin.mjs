// Bounded stdin reader for Kiro's command hooks.
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** @param {import('node:stream').Readable} stream @param {{timeoutMs?: number, maxBytes?: number}} [options] */
export function readHookInput(stream, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  if (stream.readableEnded) return Promise.resolve('');
  /** @type {Promise<string | undefined>} */
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    const timer = setTimeout(fail, timeoutMs);
    /** @param {string | undefined} value */
    function finish(value) {
      clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', fail);
      stream.pause();
      resolve(value);
    }
    /** @param {Buffer | string} chunk */
    function onData(chunk) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += data.byteLength;
      if (total > maxBytes) fail();
      else chunks.push(data);
    }
    function onEnd() {
      finish(Buffer.concat(chunks, total).toString('utf8'));
    }
    function fail() {
      finish(undefined);
    }
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', fail);
  });
}
