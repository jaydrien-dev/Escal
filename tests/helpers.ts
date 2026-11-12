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

// A helper now works by the loop rules (CLAUDE.md, Loop Engineering): a plan first, and an outcome for every step in its report. A scripted model in a test
// speaks that way through this wrapper; the tests of the rules themselves (tests/discipline.test.ts) use scripts that do not.
import type { Brain, ChatMsg, ModelTurn } from '../agents/llm.ts';
export function disciplined(t: ModelTurn, history: ChatMsg[]): ModelTurn {
  if (!t.toolCalls.length) return t;
  const calls = t.toolCalls.map((c) => c.name === 'report' && !('steps' in c.args)
    ? { ...c, args: { ...c.args, steps: [{ n: 1, outcome: Array.isArray(c.args.evidence) && c.args.evidence.length ? 'found' : 'not_found', refs: Array.isArray(c.args.evidence) ? c.args.evidence.map((e: { ref: string }) => e.ref) : [] }] } } : c);
  const planned = history.some((m) => (m as { tool_calls?: { function: { name: string } }[] }).tool_calls?.some((x) => x.function.name === 'plan'));
  if (!planned && !calls.some((c) => c.name === 'plan' || c.name === 'ask_person')) calls.unshift({ id: 'c-plan-auto', name: 'plan', args: { steps: ['Do what the job asks'] } });
  return { ...t, toolCalls: calls };
}
export const disciplinedBrain = (b: Brain): Brain => async (req) => disciplined(await b(req), req.messages);
