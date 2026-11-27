import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createHostedConnector } from '../../src/hosted/connector.js';
import type { HttpsRequestImpl } from '../../src/hosted/connector.js';
import { createHostedPolicy } from '../../src/hosted/policy.js';
import { classifyAddress } from '../../src/hosted/ssrf.js';
import { PolicyError } from '../../src/upstream-policy.js';

const TIMEOUT = 60_000;
const policy = createHostedPolicy();

// ---- reserved blocks (independent copy of the IANA registries) -----------------------------

const V4_BLOCKS: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8], [0xa9fe0000, 16],
  [0xac100000, 12], [0xc0000000, 24], [0xc0000200, 24], [0xc0586300, 24], [0xc0a80000, 16],
  [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
  [0xffffffff, 32],
];
const v4Mask = (len: number): number => (len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0);
const inV4Reserved = (n: number): boolean => V4_BLOCKS.some(([b, l]) => ((n & v4Mask(l)) >>> 0) === b);

const bytesOf = (hex: string): number[] => (hex.match(/../g) ?? []).map((h) => parseInt(h, 16));
/** [prefix hex (whole bytes), prefix bits] */
const V6_BLOCKS: ReadonlyArray<readonly [string, number]> = [
  ['00000000000000000000000000000000', 128], // ::
  ['00000000000000000000000000000001', 128], // ::1
  ['000000000000000000000000', 96], // ::/96 IPv4-compatible
  ['0064ff9b00000000000000000000', 96], // NAT64
  ['0064ff9b0001', 48], // NAT64 local use
  ['0100000000000000', 64], // 100::/64 discard-only
  ['20010000', 23],
  ['20010db8', 32],
  ['2002', 16], // 6to4
  ['3fff', 20],
  ['fc', 7],
  ['fe80', 10],
  ['fec0', 10],
  ['ff', 8],
  ['40', 2],
  ['80', 1],
];
const V6_LIST = V6_BLOCKS;

function overlay(prefixHex: string, bits: number, rnd: readonly number[]): number[] {
  const p = bytesOf(prefixHex);
  const out = rnd.slice(0, 16);
  for (let i = 0; i < bits; i++) {
    const byte = i >> 3;
    const mask = 0x80 >> (i & 7);
    out[byte] = ((p[byte] ?? 0) & mask) !== 0 ? (out[byte] as number) | mask : (out[byte] as number) & ~mask & 0xff;
  }
  return out;
}

// ---- text encodings ------------------------------------------------------------------------

const byte = fc.integer({ min: 0, max: 255 });
const rnd16 = fc.array(byte, { minLength: 16, maxLength: 16 });
const u32 = fc.integer({ min: 0, max: 0xffffffff });

interface V6Fmt { pad: number[]; upper: boolean; compress: boolean; dotted: boolean }
const v6Fmt: fc.Arbitrary<V6Fmt> = fc.record({
  pad: fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 8, maxLength: 8 }),
  upper: fc.boolean(),
  compress: fc.boolean(),
  dotted: fc.boolean(),
});

function formatV6(b: readonly number[], f: V6Fmt): string {
  const lowZero = b.slice(0, 10).every((x) => x === 0) && ((b[10] === 0 && b[11] === 0) || (b[10] === 255 && b[11] === 255));
  const dotted = f.dotted && lowZero;
  const n = dotted ? 6 : 8;
  const tokens: string[] = [];
  const zero: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const g = ((b[2 * i] as number) << 8) | (b[2 * i + 1] as number);
    let t = g.toString(16).padStart(Math.max(1, f.pad[i] as number), '0');
    if (f.upper) t = t.toUpperCase();
    tokens.push(t);
    zero.push(g === 0);
  }
  const tail = dotted ? [`${b[12]}.${b[13]}.${b[14]}.${b[15]}`] : [];
  if (!f.compress) return [...tokens, ...tail].join(':');
  let bestS = -1, bestL = 0;
  for (let i = 0; i < n; ) {
    if (!zero[i]) { i++; continue; }
    let j = i;
    while (j < n && zero[j]) j++;
    if (j - i > bestL) { bestS = i; bestL = j - i; }
    i = j;
  }
  if (bestL === 0) return [...tokens, ...tail].join(':');
  const head = tokens.slice(0, bestS).join(':');
  const rest = [...tokens.slice(bestS + bestL), ...tail].join(':');
  return `${head}::${rest}`;
}

const octets = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** Textual encodings of an IPv4 address as a URL host (all but the first are non-canonical). */
function v4Encodings(n: number, pick: number, digitPick: number, upper: boolean): string {
  const o = octets(n);
  const hex = (x: number): string => (upper ? x.toString(16).toUpperCase() : x.toString(16));
  const prefix = upper ? '0X' : '0x';
  const forms = [
    o.join('.'),
    String(n),
    `${prefix}${hex(n)}`,
    `0${n.toString(8)}`,
    `${o[0]}.${n & 0xffffff}`,
    `${o[0]}.${o[1]}.${n & 0xffff}`,
    o.map((x) => `0${x.toString(8)}`).join('.'),
    o.map((x) => `${prefix}${hex(x)}`).join('.'),
    `${o.join('.')}.`,
    o.map((x) => String(x).padStart(3, '0')).join('.'),
  ];
  const text = forms[pick % forms.length] as string;
  if (pick % (forms.length + 1) === forms.length) {
    // percent-encode one digit of the dotted form
    const d = o.join('.');
    const idxs = [...d].map((c, i) => (/[0-9]/.test(c) ? i : -1)).filter((i) => i >= 0);
    const i = idxs[digitPick % idxs.length] as number;
    return `${d.slice(0, i)}%${(d.charCodeAt(i)).toString(16)}${d.slice(i + 1)}`;
  }
  return text;
}

const v4Reserved = fc
  .tuple(fc.constantFrom(...V4_BLOCKS), u32)
  .map(([[base, len], r]) => ((base | (r & ~v4Mask(len))) >>> 0));
const v4Public = u32.filter((n) => !inV4Reserved(n));

const v6ReservedBytes: fc.Arbitrary<number[]> = fc.oneof(
  fc.tuple(fc.constantFrom(...V6_LIST), rnd16).map(([[h, bits], r]) => overlay(h, bits, r)),
  // IPv4-mapped with an embedded reserved IPv4
  v4Reserved.map((n) => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, ...octets(n)]),
);

const v6PublicBytes: fc.Arbitrary<number[]> = rnd16
  .map((r) => [0x20 | ((r[0] as number) & 0x1f), ...r.slice(1)])
  .filter((b) => {
    const [b0, b1, b2, b3] = b as [number, number, number, number];
    if (b0 === 0x20 && b1 === 0x01 && b2 < 2) return false; // 2001::/23
    if (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8) return false;
    if (b0 === 0x20 && b1 === 0x02) return false;
    if (b0 === 0x3f && b1 === 0xff && b2 < 0x10) return false;
    return true;
  });

const parse = (host: string): URL => policy.parseUrl(`https://${host}/mcp`);

describe('Property 2: SSRF filter rejects every reserved address and never connects elsewhere', () => {
  // Feature: hosted-mode, Property 2: SSRF filter rejects every reserved address and never connects elsewhere
  it('Property 2a: every reserved IPv4 address is denied in every URL-host encoding', () => {
    fc.assert(
      fc.property(v4Reserved, fc.nat(1000), fc.nat(1000), fc.boolean(), (n, pick, dp, upper) => {
        const host = v4Encodings(n, pick, dp, upper);
        expect(() => parse(host), host).toThrow(PolicyError);
        // the canonical dotted form is also denied by the bare classifier
        expect(classifyAddress(octets(n).join('.')).allowed).toBe(false);
        // and every non-canonical text is denied by the bare classifier too
        expect(classifyAddress(host).allowed, host).toBe(false);
      }),
    );
  }, TIMEOUT);

  it('Property 2a: every reserved IPv6 address (mapped, NAT64, 6to4, compatible, ...) is denied in every encoding', () => {
    fc.assert(
      fc.property(v6ReservedBytes, v6Fmt, (b, f) => {
        const text = formatV6(b, f);
        expect(classifyAddress(text).allowed, text).toBe(false);
        expect(() => parse(`[${text}]`), text).toThrow(PolicyError);
      }),
    );
  }, TIMEOUT);

  it('Property 2b: public global unicast addresses are allowed', () => {
    fc.assert(
      fc.property(v4Public, v6PublicBytes, v6Fmt, (n, b, f) => {
        const v4 = octets(n).join('.');
        expect(classifyAddress(v4).allowed, v4).toBe(true);
        expect(() => parse(v4), v4).not.toThrow();
        const v6 = formatV6(b, f);
        expect(classifyAddress(v6).allowed, v6).toBe(true);
        expect(() => parse(`[${v6}]`), v6).not.toThrow();
      }),
    );
  }, TIMEOUT);

  it('Property 2c: the connector connects only if every answer is allowed, only to the vetted address, resolving once', async () => {
    const answer = fc.oneof(
      { weight: 3, arbitrary: v4Public.map((n) => ({ text: octets(n).join('.'), ok: true })) },
      { weight: 3, arbitrary: fc.tuple(v6PublicBytes, v6Fmt).map(([b, f]) => ({ text: formatV6(b, f), ok: true })) },
      { weight: 1, arbitrary: v4Reserved.map((n) => ({ text: octets(n).join('.'), ok: false })) },
      { weight: 1, arbitrary: fc.tuple(v6ReservedBytes, v6Fmt).map(([b, f]) => ({ text: formatV6(b, f), ok: false })) },
    );
    await fc.assert(
      fc.asyncProperty(fc.array(answer, { maxLength: 4 }), fc.integer({ min: 1, max: 4 }), async (answers, sends) => {
        const seen: Array<{ host: unknown; servername: unknown; looked: string | undefined }> = [];
        const requestImpl: HttpsRequestImpl = (options) => {
          let looked: string | undefined;
          (options.lookup as unknown as (n: string, o: object, cb: (e: null, a: string, f: number) => void) => void)(
            'mcp.example.test',
            {},
            (_e, a) => { looked = a; },
          );
          seen.push({ host: options.host, servername: options.servername, looked });
          throw new Error('stop: no network in tests');
        };
        let resolutions = 0;
        const connector = createHostedConnector({
          policy,
          resolver: async () => { resolutions++; return answers.map((a) => a.text); },
          requestImpl,
        });
        const cfg = { alias: 'u', transport: 'http' as const, url: 'https://mcp.example.test/mcp' };
        const allOk = answers.length > 0 && answers.every((a) => a.ok);
        if (!allOk) {
          await expect(connector(cfg, '.')).rejects.toMatchObject({ reason: 'host_denied' });
          expect(seen).toHaveLength(0);
          expect(resolutions).toBe(1);
          return;
        }
        const transport = await connector(cfg, '.');
        await transport.start();
        for (let i = 0; i < sends; i++) {
          await transport.send({ jsonrpc: '2.0', id: i, method: 'ping' } as never).catch(() => undefined);
        }
        await transport.close().catch(() => undefined);
        expect(resolutions).toBe(1);
        expect(seen).toHaveLength(sends);
        const vetted = (answers[0] as { text: string }).text;
        for (const s of seen) {
          expect(s.host).toBe(vetted);
          expect(s.looked).toBe(vetted);
          expect(s.servername).toBe('mcp.example.test');
        }
      }),
    );
  }, TIMEOUT);
});
