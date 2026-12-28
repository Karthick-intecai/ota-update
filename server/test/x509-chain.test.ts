import { describe, expect, test } from 'vitest';
import { validateChain, validateRecoveryCertificates } from '../src/recovery/x509-chain';
import { makeCert, makeRecoverySet, pem, rsaKeyPair } from './helpers/recovery';

const set = makeRecoverySet();
const [one, two] = set.holders;
const leafKey = rsaKeyPair();
const leaf = (o: Partial<Parameters<typeof makeCert>[0]> = {}, by: 1 | 2 = 1) => {
  const h = by === 1 ? one : two;
  return makeCert({
    cn: 'shop OTA signing (managed)',
    publicKey: leafKey.rsaPublic,
    issuer: { cert: h.cert, key: h.rsaPrivate },
    days: 365,
    ...o,
  });
};

describe('validateChain (expo-updates CertificateChain rules)', () => {
  test('a leaf issued by the root validates and the leaf comes back', () => {
    const l = leaf();
    const got = validateChain([pem(l)], one.certificate);
    expect(got.serialNumber).toBe(l.serialNumber);
  });

  test('a leaf issued by holder 2, served with holder 2, validates', () => {
    const l = leaf({}, 2);
    expect(validateChain([pem(l), two.certificate], one.certificate).serialNumber).toBe(
      l.serialNumber,
    );
  });

  test('a leaf without codeSigning is refused', () => {
    expect(() => validateChain([pem(leaf({ codeSigning: false }))], one.certificate)).toThrow(
      /code signing/i,
    );
  });

  test('an intermediate without keyCertSign is refused', () => {
    const bad = makeCert({
      cn: 'acme OTA recovery 2',
      publicKey: two.rsaPublic,
      issuer: { cert: one.cert, key: one.rsaPrivate },
      ca: { pathLen: 0, keyCertSign: false },
      days: 365,
    });
    const l = makeCert({
      cn: 'x',
      publicKey: leafKey.rsaPublic,
      issuer: { cert: bad, key: two.rsaPrivate },
      days: 365,
    });
    expect(() => validateChain([pem(l), pem(bad)], one.certificate)).toThrow(/authority/i);
  });

  test('a second intermediate under a pathLen 0 intermediate is refused', () => {
    const third = rsaKeyPair();
    const deeper = makeCert({
      cn: 'deeper',
      publicKey: third.rsaPublic,
      issuer: { cert: two.cert, key: two.rsaPrivate },
      ca: { pathLen: 0 },
      days: 365,
    });
    const l = makeCert({
      cn: 'x',
      publicKey: leafKey.rsaPublic,
      issuer: { cert: deeper, key: third.rsaPrivate },
      days: 365,
    });
    expect(() => validateChain([pem(l), pem(deeper), two.certificate], one.certificate)).toThrow(
      /pathLen/i,
    );
  });

  test('an expired leaf is refused', () => {
    const old = leaf({ notBefore: new Date(Date.now() - 400 * 86_400_000), days: 365 });
    expect(() => validateChain([pem(old)], one.certificate)).toThrow(/valid/i);
  });

  test('a chain in the wrong order is refused', () => {
    const l = leaf({}, 2);
    expect(() => validateChain([two.certificate, pem(l)], one.certificate)).toThrow();
  });

  test('a leaf issued by another root is refused', () => {
    const other = makeRecoverySet('other');
    expect(() => validateChain([pem(leaf())], other.holders[0].certificate)).toThrow();
  });
});

describe('validateRecoveryCertificates', () => {
  test('a root and an intermediate issued by it pass', () => {
    expect(() => validateRecoveryCertificates(one.certificate, two.certificate)).not.toThrow();
  });

  test('holder 2 not issued by holder 1 is refused', () => {
    const other = makeRecoverySet('other');
    expect(() =>
      validateRecoveryCertificates(one.certificate, other.holders[1].certificate),
    ).toThrow();
  });

  test('a holder 1 certificate that is not a CA root is refused', () => {
    expect(() => validateRecoveryCertificates(pem(leaf()), two.certificate)).toThrow();
  });
});
