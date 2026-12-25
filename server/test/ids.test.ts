import { describe, expect, test } from 'vitest';
import { newPublicId } from '../src/ids';

describe('newPublicId', () => {
  test('is the prefix, an underscore and 26 lowercase base32 characters', () => {
    expect(newPublicId('org')).toMatch(/^org_[a-z2-7]{26}$/);
  });

  test.each(['org', 'prj', 'app', 'env', 'chn', 'key', 'cit', 'pat', 'inv', 'dev'] as const)(
    'keeps the %s prefix',
    (prefix) => {
      expect(newPublicId(prefix)).toMatch(new RegExp(`^${prefix}_[a-z2-7]{26}$`));
    },
  );

  test('1000 IDs are unique', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newPublicId('org')));
    expect(ids.size).toBe(1000);
  });

  test('uses all 32 base32 characters (random, not a fixed pattern)', () => {
    const chars = new Set(
      Array.from({ length: 200 }, () => newPublicId('prj').slice(4))
        .join('')
        .split(''),
    );
    expect(chars.size).toBe(32);
  });
});
