import { describe, expect, test } from 'vitest';
import { encodeMultipart } from '../src/expo/multipart';
import { parseMultipart } from './helpers/multipart';

describe('encodeMultipart', () => {
  test('round-trips two parts with their headers and exact bytes (including CRLF inside a body)', () => {
    const manifest = Buffer.from('{"id":"x",\r\n"a":1}');
    const { body, boundary } = encodeMultipart([
      {
        name: 'manifest',
        body: manifest,
        headers: { 'expo-signature': 'sig="abc", keyid="main"' },
      },
      { name: 'extensions', body: Buffer.from('{"assetRequestHeaders":{}}') },
    ]);
    const parts = parseMultipart(body, `multipart/mixed; boundary=${boundary}`);
    expect(parts.map((p) => p.name)).toEqual(['manifest', 'extensions']);
    expect(parts[0]!.body.equals(manifest)).toBe(true);
    expect(parts[0]!.headers['expo-signature']).toBe('sig="abc", keyid="main"');
    expect(parts[0]!.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(parts[1]!.headers['expo-signature']).toBeUndefined();
  });

  test('boundary never occurs inside a part body', () => {
    for (let i = 0; i < 20; i++) {
      const { boundary } = encodeMultipart([{ name: 'm', body: Buffer.from('x') }]);
      const sneaky = Buffer.from(`--${boundary}`);
      const out = encodeMultipart([{ name: 'm', body: sneaky }]);
      expect(out.boundary).not.toBe('');
      expect(sneaky.includes(Buffer.from(out.boundary))).toBe(
        sneaky.toString().includes(out.boundary),
      );
      expect(
        parseMultipart(out.body, `multipart/mixed; boundary=${out.boundary}`)[0]!.body.equals(
          sneaky,
        ),
      ).toBe(true);
    }
  });
});
