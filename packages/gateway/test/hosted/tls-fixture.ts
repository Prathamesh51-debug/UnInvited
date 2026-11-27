import { generateKeyPairSync, sign } from 'node:crypto';

/**
 * Builds a throwaway self-signed ECDSA P-256 certificate in memory (no files, no openssl), valid for
 * one DNS name. Test only; the key never leaves the process.
 */
const len = (n: number): Buffer => {
  if (n < 128) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const oid = (bytes: number[]): Buffer => tlv(0x06, Buffer.from(bytes));
const OID_CN = oid([0x55, 0x04, 0x03]);
const OID_SAN = oid([0x55, 0x1d, 0x11]);
const OID_ECDSA_SHA256 = oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]);

export function selfSignedCert(dnsName: string): { cert: string; key: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const name = tlv(0x30, tlv(0x31, tlv(0x30, OID_CN, tlv(0x0c, Buffer.from(dnsName)))));
  const sigAlg = tlv(0x30, OID_ECDSA_SHA256);
  const validity = tlv(0x30, tlv(0x17, Buffer.from('200101000000Z')), tlv(0x17, Buffer.from('491231235959Z')));
  const san = tlv(0x30, tlv(0x30, OID_SAN, tlv(0x04, tlv(0x30, tlv(0x82, Buffer.from(dnsName))))));
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    sigAlg,
    name,
    validity,
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, san),
  );
  const signature = sign('sha256', tbs, privateKey);
  const der = tlv(0x30, tbs, sigAlg, tlv(0x03, Buffer.from([0]), signature));
  const pem = (label: string, data: Buffer): string =>
    `-----BEGIN ${label}-----\n${data.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END ${label}-----\n`;
  return {
    cert: pem('CERTIFICATE', der),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  };
}
