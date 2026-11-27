import { isIP } from 'node:net';

/**
 * SSRF address classifier for hosted mode. Default deny: an address is allowed only if it is
 * global unicast and in no reserved block.
 *
 * Reserved blocks follow the IANA special-purpose registries:
 *   IPv4: https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml
 *   IPv6: https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml
 *   IPv6 unicast allocation (2000::/3 is the only global unicast block):
 *         https://www.iana.org/assignments/ipv6-unicast-address-assignments/ipv6-unicast-address-assignments.xhtml
 * plus RFC 6052 / RFC 8215 (NAT64), RFC 3056 (6to4), RFC 4291 (mapped, compatible) and RFC 9637 (3fff::/20).
 *
 * Parsing is strict and our own. node:net `isIP` is a second opinion: when the two disagree on whether
 * a literal is valid, or on its family, the literal is rejected. Only canonical forms are accepted
 * (no decimal, octal, hex, or short IPv4; no zone ids).
 */

export type AddressVerdict = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

const deny = (reason: string): AddressVerdict => ({ allowed: false, reason });
const ALLOW: AddressVerdict = { allowed: true };

/** Strict canonical dotted-quad: four decimal parts, 0-255, no leading zeros, nothing else. */
export function parseIPv4Strict(text: string): Uint8Array | undefined {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const p = parts[i] as string;
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return undefined;
    const n = Number(p);
    if (n > 255) return undefined;
    out[i] = n;
  }
  return out;
}

/** Strict IPv6 parser (compressed, expanded, optional dotted IPv4 tail). No zone ids, no brackets. */
export function parseIPv6Strict(text: string): Uint8Array | undefined {
  if (!/^[0-9a-fA-F:.]+$/.test(text)) return undefined;
  const halves = text.split('::');
  if (halves.length > 2) return undefined;

  const parseGroups = (s: string, allowV4Tail: boolean): number[] | undefined => {
    if (s === '') return [];
    const items = s.split(':');
    const groups: number[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i] as string;
      if (item.includes('.')) {
        if (!allowV4Tail || i !== items.length - 1) return undefined;
        const v4 = parseIPv4Strict(item);
        if (v4 === undefined) return undefined;
        groups.push(((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number));
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(item)) return undefined;
        groups.push(parseInt(item, 16));
      }
    }
    return groups;
  };

  let groups: number[];
  if (halves.length === 1) {
    const g = parseGroups(text, true);
    if (g === undefined || g.length !== 8) return undefined;
    groups = g;
  } else {
    const head = parseGroups(halves[0] as string, false);
    const tail = parseGroups(halves[1] as string, true);
    if (head === undefined || tail === undefined) return undefined;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return undefined; // '::' stands for at least one group
    groups = [...head, ...new Array<number>(missing).fill(0), ...tail];
  }
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  return out;
}

const V4_RESERVED: ReadonlyArray<readonly [string, number, string]> = [
  ['0.0.0.0', 8, 'this-network'],
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'shared-address-space'],
  ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'ietf-protocol-assignments'],
  ['192.0.2.0', 24, 'documentation'],
  ['192.88.99.0', 24, 'deprecated-6to4-relay'],
  ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'benchmarking'],
  ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'],
  ['224.0.0.0', 4, 'multicast'],
  ['240.0.0.0', 4, 'reserved'],
  ['255.255.255.255', 32, 'broadcast'],
];

const toU32 = (b: Uint8Array): number =>
  (((b[0] as number) << 24) | ((b[1] as number) << 16) | ((b[2] as number) << 8) | (b[3] as number)) >>> 0;

const V4_BLOCKS = V4_RESERVED.map(([base, len, name]) => {
  const bytes = parseIPv4Strict(base) as Uint8Array;
  const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
  return { net: (toU32(bytes) & mask) >>> 0, mask, name };
});

function classifyV4Bytes(b: Uint8Array): AddressVerdict {
  const n = toU32(b);
  for (const blk of V4_BLOCKS) {
    if (((n & blk.mask) >>> 0) === blk.net) return deny(`ipv4-${blk.name}`);
  }
  return ALLOW;
}

/** True when the first `bits` bits of `b` equal those of `prefix` (a hex string of whole bytes). */
function hasPrefix(b: Uint8Array, prefixHex: string, bits: number): boolean {
  for (let i = 0; i < bits; i += 8) {
    const want = parseInt(prefixHex.slice((i / 8) * 2, (i / 8) * 2 + 2) || '00', 16);
    const rem = Math.min(8, bits - i);
    const mask = (0xff << (8 - rem)) & 0xff;
    if (((b[i / 8] as number) & mask) !== (want & mask)) return false;
  }
  return true;
}

// Special blocks inside 2000::/3 that are not globally routable unicast.
const V6_SPECIAL_IN_GLOBAL: ReadonlyArray<readonly [string, number, string]> = [
  ['20010000', 23, 'ietf-protocol-assignments'], // 2001::/23
  ['20010db8', 32, 'documentation'], // 2001:db8::/32
  ['2002', 16, '6to4'], // 2002::/16, rejected whole
  ['3fff', 20, 'documentation'], // 3fff::/20
];

function classifyV6Bytes(b: Uint8Array): AddressVerdict {
  // IPv4-mapped ::ffff:0:0/96: classify the embedded IPv4.
  if (hasPrefix(b, '00000000000000000000ffff', 96)) return classifyV4Bytes(b.slice(12, 16));
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48: rejected whole (embedded IPv4 is not trusted).
  if (hasPrefix(b, '0064ff9b00000000000000000000', 96)) return deny('ipv6-nat64');
  if (hasPrefix(b, '0064ff9b0001', 48)) return deny('ipv6-nat64-local');
  // Only 2000::/3 is global unicast. Everything else (::, ::1, ::/96 compatible, 100::/64,
  // fc00::/7, fe80::/10, fec0::/10, ff00::/8, and all unallocated space) is denied.
  if (((b[0] as number) & 0xe0) !== 0x20) return deny('ipv6-not-global-unicast');
  for (const [hex, bits, name] of V6_SPECIAL_IN_GLOBAL) {
    if (hasPrefix(b, hex, bits)) return deny(`ipv6-${name}`);
  }
  return ALLOW;
}

/**
 * Classify an IP literal (no brackets). Anything that is not a canonical IPv4 or IPv6 literal that
 * both our parser and node:net accept is denied.
 */
export function classifyAddress(ip: string): AddressVerdict {
  if (typeof ip !== 'string' || ip.length === 0 || ip.length > 45) return deny('invalid');
  const family = isIP(ip);
  if (family === 4) {
    const b = parseIPv4Strict(ip);
    return b === undefined ? deny('parser-disagreement') : classifyV4Bytes(b);
  }
  if (family === 6) {
    const b = parseIPv6Strict(ip);
    return b === undefined ? deny('parser-disagreement') : classifyV6Bytes(b);
  }
  // node:net says "not an IP". If our parser accepts it anyway, that is a disagreement; either way, deny.
  const mine = parseIPv4Strict(ip) ?? parseIPv6Strict(ip);
  return deny(mine === undefined ? 'invalid' : 'parser-disagreement');
}
