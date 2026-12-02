import { generateKey, KEY_LENGTH, KEY_PATTERN } from './key-generator.js';

describe('generateKey', () => {
  it('returns KEY_LENGTH (7) base62 characters', () => {
    const key = generateKey();
    expect(KEY_LENGTH).toBe(7);
    expect(key).toMatch(/^[0-9A-Za-z]{7}$/);
  });

  it('produces no duplicates in 10k samples', () => {
    const keys = Array.from({ length: 10_000 }, generateKey);
    expect(keys.every((k) => KEY_PATTERN.test(k))).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('KEY_PATTERN', () => {
  it.each(['aB3xY9z', '0000000'])('accepts %s', (key) => {
    expect(KEY_PATTERN.test(key)).toBe(true);
  });

  it.each(['abc', 'aB3xY9z1', 'aB3-Y9z', '../etc', ''])('rejects %s', (key) => {
    expect(KEY_PATTERN.test(key)).toBe(false);
  });
});
