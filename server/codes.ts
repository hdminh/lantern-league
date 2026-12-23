import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * No 0/O, 1/I/L, 2/Z, 5/S or 8/B, so a code survives being read aloud or written down.
 * No A, D, E, U, W or Y, because a Vietnamese input method turns them into other letters while typing.
 */
export const CODE_ALPHABET = '34679CFGHJKMNPQRTVX';
export const CODE_LENGTH = 5;

export function randomCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

export function randomToken(): string {
  return randomBytes(18).toString('base64url');
}

export function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
