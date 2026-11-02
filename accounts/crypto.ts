import { argon2Sync, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Passwords: argon2id from node:crypto (OWASP minimum cost: 19 MiB, 2 passes, 1 lane).
const ARGON = { parallelism: 1, tagLength: 32, memory: 19456, passes: 2 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const tag = argon2Sync('argon2id', { message: password, nonce: salt, ...ARGON });
  return `argon2id$${salt.toString('base64')}$${tag.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, salt, tag] = stored.split('$');
  if (alg !== 'argon2id') return false;
  const got = argon2Sync('argon2id', { message: password, nonce: Buffer.from(salt, 'base64'), ...ARGON });
  return timingSafeEqual(got, Buffer.from(tag, 'base64'));
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newSecret = () => randomBytes(32).toString('base64url');

// TOTP (RFC 6238): 6 digits, 30 s steps, SHA-1, one step of clock drift allowed.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newTotpSecret(): string {
  let bits = '';
  for (const b of randomBytes(20)) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{5}/g)!.map((c) => B32[parseInt(c, 2)]).join('');
}

function totpAt(secret: string, step: number): string {
  let bits = '';
  for (const c of secret) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[19] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const totpNow = (secret: string, now = new Date()) => totpAt(secret, Math.floor(now.getTime() / 30000));

export function verifyTotp(secret: string, code: string, now = new Date()): boolean {
  const step = Math.floor(now.getTime() / 30000);
  return [-1, 0, 1].some((d) => totpAt(secret, step + d) === code);
}
