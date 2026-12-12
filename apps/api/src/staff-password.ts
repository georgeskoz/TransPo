/**
 * Staff portal passwords. Hashed with scrypt (Node's built-in crypto, no native module to build):
 * N=2^15, r=8, p=3 is one of OWASP's recommended scrypt settings. The settings are stored with each hash,
 * so they can be raised later without breaking existing passwords.
 *
 * Format: scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>. scripts/add-staff.mjs writes the same format.
 */
import { randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const N = 2 ** 15, R = 8, P = 3, KEYLEN = 32;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 200;

function scrypt(password: string, salt: Buffer, keylen: number, o: ScryptOptions): Promise<Buffer> {
  return new Promise((ok, fail) => scryptCb(password.normalize('NFKC'), salt, keylen, o, (e, k) => (e ? fail(e) : ok(k))));
}
const maxmem = (n: number, r: number) => 128 * n * r * 2;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: maxmem(N, R) });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const parts = (stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    // Same work as a real check, so a missing account or password can't be told apart by timing.
    await hashPassword(password);
    return false;
  }
  const [n, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (!(n >= 2 ** 14 && n <= 2 ** 20 && r >= 1 && r <= 32 && p >= 1 && p <= 16)) return false;
  const expected = Buffer.from(parts[5]!, 'base64url');
  const key = await scrypt(password, Buffer.from(parts[4]!, 'base64url'), expected.length, { N: n, r, p, maxmem: maxmem(n, r) });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Why a password is refused, or null when it is fine. */
/** `email`: the person's email or username; a password containing it is refused. */
export function passwordProblem(password: string, email?: string | null): 'password_too_short' | 'password_too_long' | 'password_too_simple' | null {
  if (password.length < PASSWORD_MIN) return 'password_too_short';
  if (password.length > PASSWORD_MAX) return 'password_too_long';
  const lower = password.toLowerCase();
  if (new Set(lower).size < 5) return 'password_too_simple';
  const name = email?.toLowerCase().split('@')[0];
  if (name && name.length >= 4 && lower.includes(name)) return 'password_too_simple';
  if (/^(?:password|motdepasse|transpo|protaxi|azerty|qwerty|123456)/i.test(lower)) return 'password_too_simple';
  return null;
}

/** A temporary password a super admin hands over: 16 characters, no look-alikes (0/O, 1/l/I), in groups of 4. */
export function temporaryPassword(): string {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const s = Array.from({ length: 16 }, () => abc[randomInt(abc.length)]).join('');
  return s.match(/.{4}/g)!.join('-');
}
