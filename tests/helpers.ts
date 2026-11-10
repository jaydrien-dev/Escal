import type { Jev } from '../decisions/jev.ts';
import { PGlite } from '@electric-sql/pglite';
import { acceptInvite, authenticate, confirmMfa, invite, login, signUp, startMfa, type Actor } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { SCHEMA } from '../tenancy/schema.ts';

// In-process Postgres. Runs as the application role, like production.
export async function appDb() {
  const db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec('SET ROLE escal_app');
  return db;
}
export const asOwner = (db: PGlite) => db.exec('RESET ROLE');
export const asApp = (db: PGlite) => db.exec('SET ROLE escal_app');

export const PW = 'correct horse battery';
export const consent = true;

export type Db = Awaited<ReturnType<typeof appDb>>;

// An organisation whose admin has MFA on and a verified session.
export async function org(db: Db, email = 'a@x.test') {
  const { tenantId, profileId } = await signUp(db, { orgName: 'Org', name: 'Admin', email, password: PW, consent });
  let actor = await authenticate(db, await login(db, email, PW));
  const secret = await startMfa(actor);
  await confirmMfa(actor, totpNow(secret));
  actor = await authenticate(db, await login(db, email, PW, totpNow(secret)));
  return { tenantId, profileId, actor, secret };
}

export async function addMember(db: Db, admin: Actor, email: string, role: 'admin' | 'employee') {
  const token = await invite(admin, email, role);
  const { profileId } = await acceptInvite(db, token, { name: email, password: PW, consent });
  return { profileId, token: await login(db, email, PW) };
}

// Test Jev stubs answer their own questions. The privacy check (the question with an "allowed" option) is answered "allowed",
// so a test that is not about privacy does not have to know it exists. Privacy tests write their own stub.
export const allowPrivacy = (j: Jev): Jev => ({
  ...j,
  client: { call: async (state, qs) => ('allowed' in ((qs.q as { criteria?: object }).criteria ?? {})
    ? { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'allowed', confidence: 0.95 } } } : j.client.call(state, qs)) },
});
