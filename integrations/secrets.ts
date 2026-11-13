import { AccountError } from '../accounts/accounts.ts';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { TenantDal } from '../tenancy/dal.ts';

// OAuth tokens and app passwords (Session 13A). AES-256-GCM, key from CREDENTIAL_KEY (32 bytes, base64 or 64 hex characters),
// the tenant id bound in as authenticated data so one tenant's sealed value cannot be opened as another's.
// Nothing here is ever logged, audited, shown or put in an error. `getCredentials` is the only way back to plain text.
const key = (env: Record<string, string | undefined> = process.env): Buffer => {
  const v = env.CREDENTIAL_KEY ?? '';
  const k = /^[0-9a-f]{64}$/i.test(v) ? Buffer.from(v, 'hex') : Buffer.from(v, 'base64');
  if (k.length !== 32) throw new AccountError('Storing credentials, or turning on two-step sign-in, needs CREDENTIAL_KEY (32 bytes) in the environment.');
  return k;
};

export function seal(plain: string, tenantId: string, env?: Record<string, string | undefined>): string {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(env), iv);
  c.setAAD(Buffer.from(tenantId));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}

export function unseal(sealed: string, tenantId: string, env?: Record<string, string | undefined>): string {
  try {
    const [iv, tag, ct] = sealed.split('.').map((x) => Buffer.from(x, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', key(env), iv);
    d.setAAD(Buffer.from(tenantId));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  } catch { throw new AccountError('Stored credentials could not be read.'); }
}

export type Credentials = { kind: 'password'; password: string; fields?: { label: string; value: string }[] } | { kind: 'oauth'; refresh_token: string; access_token: string; expires_at: number };

export async function putCredentials(dal: TenantDal, connectionId: string, c: Credentials, env?: Record<string, string | undefined>): Promise<void> {
  const ciphertext = seal(JSON.stringify(c), dal.tenantId, env);
  if ((await dal.update('connection_secrets', { ciphertext, updated_at: new Date().toISOString() }, { connection_id: connectionId })) === 0) {
    await dal.insert('connection_secrets', { connection_id: connectionId, ciphertext });
  }
}

export async function getCredentials(dal: TenantDal, connectionId: string, env?: Record<string, string | undefined>): Promise<Credentials | null> {
  const [row] = await dal.find<{ ciphertext: string | null }>('connection_secrets', { connection_id: connectionId });
  return row?.ciphertext ? (JSON.parse(unseal(row.ciphertext, dal.tenantId, env)) as Credentials) : null;
}

export const clearCredentials = (dal: TenantDal, connectionId: string) =>
  dal.update('connection_secrets', { ciphertext: null, updated_at: new Date().toISOString() }, { connection_id: connectionId });
