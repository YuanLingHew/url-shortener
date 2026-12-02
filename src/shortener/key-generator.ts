import { randomInt } from 'node:crypto';

/** Characters a Key is made of (base62). */
const ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Length of newly generated Keys (DESIGN.md §4.1). */
export const KEY_LENGTH = 7;

/**
 * Shape of a valid Key. Printed QR codes can't be reissued, so if KEY_LENGTH ever grows,
 * this must accept the old length too (e.g. `{7,8}`), never replace it (DESIGN.md §4.2).
 */
export const KEY_PATTERN = new RegExp(`^[0-9A-Za-z]{${KEY_LENGTH}}$`);

/**
 * Generates a random base62 Key using a cryptographic RNG (no modulo bias).
 *
 * @returns a new Key of KEY_LENGTH characters
 */
export function generateKey(): string {
  let key = '';
  for (let i = 0; i < KEY_LENGTH; i++) {
    key += ALPHABET[randomInt(ALPHABET.length)];
  }
  return key;
}
