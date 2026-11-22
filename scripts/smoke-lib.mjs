// Smoke checks for a deployed UnInvited dashboard. Node built-ins only.

const FIRST_TIMEOUT_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const EXPECTED_SCENARIOS = 5;

function describe(err) {
  if (err instanceof Error) return err.name === 'TimeoutError' ? 'timeout' : `${err.name}: ${err.message}`;
  return 'unknown error';
}

/**
 * @param {string} baseUrl
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ name: string, ok: boolean, detail: string }[]>}
 */
export async function runSmoke(baseUrl, opts = {}) {
  const doFetch = opts.fetchImpl ?? fetch;
  const base = new URL(baseUrl);
  const origin = base.origin;
  let first = true;

  async function request(method, path) {
    const timeout = opts.timeoutMs ?? (first ? FIRST_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    first = false;
    return doFetch(new URL(path, base).href, {
      method,
      headers: { Origin: origin },
      signal: AbortSignal.timeout(timeout),
    });
  }

  async function check(name, fn) {
    try {
      const detail = await fn();
      return { name, ok: true, detail: detail ?? 'ok' };
    } catch (err) {
      return { name, ok: false, detail: err instanceof CheckFailure ? err.message : describe(err) };
    }
  }

  class CheckFailure extends Error {}
  const fail = (msg) => {
    throw new CheckFailure(msg);
  };

  const results = [];

  results.push(
    await check('healthz', async () => {
      const res = await request('GET', '/healthz');
      if (res.status !== 200) fail(`status ${res.status}`);
    }),
  );

  results.push(
    await check('root', async () => {
      const res = await request('GET', '/');
      if (res.status !== 200) fail(`status ${res.status}`);
      if (!res.headers.get('content-security-policy')) fail('missing content-security-policy');
      if (res.headers.get('x-content-type-options')?.toLowerCase() !== 'nosniff') fail('missing x-content-type-options: nosniff');
    }),
  );

  results.push(
    await check('scenarios', async () => {
      const res = await request('GET', '/api/scenarios');
      if (res.status !== 200) fail(`status ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body)) fail('not an array');
      if (body.length !== EXPECTED_SCENARIOS) fail(`expected ${EXPECTED_SCENARIOS} scenarios, got ${body.length}`);
      const names = body.map((s) => (s !== null && typeof s === 'object' ? s.name : undefined));
      if (!names.includes('path-traversal')) fail('path-traversal not listed');
    }),
  );

  results.push(
    await check('run', async () => {
      const created = await request('POST', '/api/sandbox');
      if (created.status !== 201) fail(`create sandbox: status ${created.status}`);
      const { id } = await created.json();
      if (typeof id !== 'string' || id.length === 0) fail('no sandbox id');
      const res = await request('POST', `/api/sandbox/${encodeURIComponent(id)}/scenario/path-traversal`);
      if (res.status !== 200) fail(`run: status ${res.status}`);
      const trace = await res.json();
      const steps = trace !== null && typeof trace === 'object' ? trace.steps : undefined;
      if (!Array.isArray(steps)) fail('trace has no steps');
      if (!steps.some((s) => s !== null && typeof s === 'object' && s.verdict === 'DENY')) fail('no DENY step in trace');
    }),
  );

  return results;
}
