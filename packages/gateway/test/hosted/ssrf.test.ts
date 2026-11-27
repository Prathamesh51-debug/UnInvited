import { describe, expect, it } from 'vitest';
import { classifyAddress, parseIPv4Strict, parseIPv6Strict } from '../../src/hosted/ssrf.js';
import { testOnlyAllowAddress } from '../../src/hosted/test-support.js';

const denied = (ip: string): boolean => !classifyAddress(ip).allowed;

describe('classifyAddress: IPv4', () => {
  const reserved = [
    '0.0.0.0', '0.255.255.255', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.100.100.200', '100.127.255.255',
    '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.0.192',
    '192.0.2.5', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9',
    '224.0.0.1', '239.255.255.255', '240.0.0.1', '254.255.255.255', '255.255.255.255',
  ];
  it.each(reserved)('denies %s', (ip) => expect(denied(ip)).toBe(true));

  const global = ['8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '198.17.255.255', '198.20.0.1', '93.184.216.34'];
  it.each(global)('allows %s', (ip) => expect(classifyAddress(ip).allowed).toBe(true));
});

describe('classifyAddress: IPv6', () => {
  const reserved = [
    '::', '::1', '::2', '::127.0.0.1', '::8.8.8.8', '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::ffff:10.0.0.1', '::ffff:0:0',
    '64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '64:ff9b:1::1', '64:ff9b:1:ffff::1',
    '100::1', '100::ffff:ffff:ffff:ffff',
    '2001::1', '2001:1::1', '2001:1ff::1', '2001:db8::1', '2001:0db8:ffff::1',
    '2002::1', '2002:7f00:1::1', '2002:808:808::1', '3fff::1', '3fff:fff::1',
    'fc00::1', 'fd00:ec2::254', 'fe80::1', 'febf::1', 'fec0::1', 'ff02::1', 'ff00::',
    '1::1', '4000::1', 'fe00::1',
  ];
  it.each(reserved)('denies %s', (ip) => expect(denied(ip)).toBe(true));

  const global = ['2606:4700:4700::1111', '2001:200::1', '2001:4860:4860::8888', '2a00:1450:4001::1', '::ffff:8.8.8.8', '3ffe::1'];
  it.each(global)('allows %s', (ip) => expect(classifyAddress(ip).allowed).toBe(true));
});

describe('classifyAddress: rejects non-canonical and ambiguous literals', () => {
  const bad = [
    '', ' ', 'localhost', 'example.com',
    '2130706433', '0177.0.0.1', '0x7f.1', '0x7f.0.0.1', '127.1', '127.0.1', '1.2.3', '08.8.8.8', '010.0.0.1',
    '127.0.0.1.', '127.0.0.1/8', '127.0.0.1:80', '256.1.1.1', '1.2.3.4.5', '-1.0.0.1', '+1.0.0.1', '1.2.3.0x4',
    'fe80::1%eth0', '[::1]', '::1::2', ':::', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7::8:9', '12345::1', 'g::1',
    '1:2:3:4:5:6:7:8::', '::ffff:127.1', '::ffff:0177.0.0.1', '1.2.3.4::',
  ];
  it.each(bad)('denies %j', (ip) => expect(denied(ip)).toBe(true));

  it('denies non-string and over-long input', () => {
    expect(denied(undefined as unknown as string)).toBe(true);
    expect(denied('1'.repeat(100))).toBe(true);
  });
});

describe('strict parsers', () => {
  it('parse canonical forms only', () => {
    expect(Array.from(parseIPv4Strict('8.8.4.4') ?? [])).toEqual([8, 8, 4, 4]);
    expect(parseIPv4Strict('0177.0.0.1')).toBeUndefined();
    expect(parseIPv6Strict('::ffff:1.2.3.4')?.slice(10)).toEqual(new Uint8Array([255, 255, 1, 2, 3, 4]));
    expect(parseIPv6Strict('1::2')?.[15]).toBe(2);
    expect(parseIPv6Strict('fe80::1%1')).toBeUndefined();
  });
});

describe('testOnlyAllowAddress', () => {
  it('allows only the listed addresses and defers to the classifier otherwise', () => {
    const classify = testOnlyAllowAddress(['127.0.0.1']);
    expect(classify('127.0.0.1').allowed).toBe(true);
    expect(classify('127.0.0.2').allowed).toBe(false);
    expect(classify('8.8.8.8').allowed).toBe(true);
  });
});
