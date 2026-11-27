// Smoke checks for a deployed UnInvited dashboard. Node built-ins only.

const FIRST_TIMEOUT_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const EXPECTED_SCENARIOS = 5;

function describe(err) {
  // A JSON parse message can quote the body, which may hold a workspace key or token.
  if (err instanceof SyntaxError) return 'invalid json';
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

  async function request(method, path, extra = {}) {
    const timeout = opts.timeoutMs ?? (first ? FIRST_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    first = false;
    const headers = { Origin: origin, ...(extra.headers ?? {}) };
    if (extra.json !== undefined) headers['Content-Type'] = 'application/json';
    return doFetch(new URL(path, base).href, {
      method,
      headers,
      ...(extra.json === undefined ? {} : { body: JSON.stringify(extra.json) }),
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
    await check('watch', async () => {
      const res = await request('GET', '/watch');
      if (res.status !== 200) fail(`status ${res.status}`);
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

  // Hosted flow: only when the deployment says it runs in hosted mode. A 404 means an older or
  // non-hosted build, which is fine. The workspace it creates is never deleted by the script; it
  // is removed by the server's idle sweep after WORKSPACE_IDLE_TTL_MS.
  let hosted = false;
  const statusResult = await check('hosted-status', async () => {
    const res = await request('GET', '/api/hosted/status');
    if (res.status === 404) return 'not hosted';
    if (res.status !== 200) fail(`status ${res.status}`);
    const body = await res.json();
    if (body === null || typeof body !== 'object' || typeof body.hosted !== 'boolean') fail('unexpected body');
    hosted = body.hosted;
    return hosted ? 'hosted' : 'not hosted';
  });
  results.push(statusResult);
  if (statusResult.ok && hosted) results.push(...(await hostedFlow()));

  return results;

  /** Each step is one PASS/FAIL line. Details name a status or a step, never a key or token. */
  async function hostedFlow() {
    const out = [];
    const state = {};
    let broken = false;
    async function step(name, fn, independent = false) {
      if (broken && !(independent && state.token !== undefined)) {
        out.push({ name, ok: false, detail: 'skipped: an earlier step failed' });
        return;
      }
      const r = await check(name, fn);
      if (!r.ok && !independent) broken = true;
      out.push(r);
    }
    const auth = () => ({ Authorization: `Bearer ${state.key}` });
    const api = async (method, path, json) => request(method, path, { headers: auth(), ...(json === undefined ? {} : { json }) });

    await step('hosted-create', async () => {
      const res = await request('POST', '/api/workspaces', { json: {} });
      if (res.status !== 201) fail(`status ${res.status}`);
      const body = await res.json();
      if (typeof body?.id !== 'string' || typeof body?.key !== 'string') fail('no workspace id or key');
      state.id = body.id;
      state.key = body.key;
    });
    await step('hosted-demo', async () => {
      const res = await api('POST', '/api/ws/demo', {});
      if (res.status !== 201) fail(`status ${res.status}`);
      const body = await res.json();
      if (typeof body?.identityId !== 'string') fail('no identity id');
      state.identityId = body.identityId;
    });
    await step('hosted-approve', async () => {
      const ident = await api('POST', '/api/ws/servers/demo/identity/approve', { expectedId: state.identityId });
      if (ident.status !== 204) fail(`identity: status ${ident.status}`);
      const list = await api('GET', '/api/ws/servers/demo/tools');
      if (list.status !== 200) fail(`tools: status ${list.status}`);
      const tools = await list.json();
      const read = Array.isArray(tools) ? tools.find((t) => t?.name === 'read_file') : undefined;
      if (typeof read?.fingerprint !== 'string') fail('read_file not listed');
      const appr = await api('POST', '/api/ws/servers/demo/tools/read_file/approve', { expectedFingerprint: read.fingerprint });
      if (appr.status !== 200) fail(`tool: status ${appr.status}`);
    });
    await step('hosted-map', async () => {
      const res = await api('PUT', '/api/ws/servers/demo/resources/read_file', { arg: 'path' });
      if (res.status !== 200) fail(`status ${res.status}`);
    });
    await step('hosted-invite', async () => {
      const res = await api('POST', '/api/ws/invitations', {
        label: 'smoke',
        tools: ['demo__read_file'],
        prefixes: ['/case/42/'],
        expires: '1h',
      });
      if (res.status !== 200 && res.status !== 201) fail(`status ${res.status}`);
      const body = await res.json();
      if (typeof body?.token !== 'string') fail('no invitation');
      state.token = body.token;
    });

    async function mcpCall(path) {
      const res = await request('POST', `/mcp/${encodeURIComponent(state.id)}`, {
        headers: { Authorization: `Bearer ${state.token}`, Accept: 'application/json, text/event-stream' },
        json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo__read_file', arguments: { path } } },
      });
      if (res.status >= 500) fail(`status ${res.status}`);
      const text = await res.text();
      let payload;
      if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
        const line = text.split('\n').find((l) => l.startsWith('data:'));
        payload = line === undefined ? undefined : JSON.parse(line.slice(5));
      } else {
        payload = text === '' ? undefined : JSON.parse(text);
      }
      if (payload === null || typeof payload !== 'object') return { status: res.status, denied: true };
      return { status: res.status, denied: payload.error !== undefined || payload.result?.isError === true };
    }
    await step('hosted-call-allowed', async () => {
      const r = await mcpCall('/case/42/notes.md');
      if (r.status !== 200 || r.denied) fail('call was denied');
    }, true);
    await step('hosted-call-denied', async () => {
      const r = await mcpCall('/hr/salaries.csv');
      if (!r.denied) fail('call outside the prefix was allowed');
    }, true);
    return out;
  }
}
