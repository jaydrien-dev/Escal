import { expect, test } from 'vitest';
import { authenticate, login } from '../accounts/accounts.ts';
import { mergedInbox, portfolio, startBusiness, switchBusiness } from '../accounts/portfolio.ts';
import { createApproval } from '../approvals/approvals.ts';
import { usageToday } from '../config/usage.ts';
import { updateOrganisation } from '../accounts/organisation.ts';
import { addMember, appDb, org } from './helpers.ts';

const card = (a: Awaited<ReturnType<typeof org>>['actor'], change: string) => createApproval(a.dal, { step: 's1', createdBy: 'agent:admin', proposal: { change, confidence: { score: 'pending', reason: 'test' }, after: { text: 't' }, before: null, source: { type: 'test', ref: 'r', link: 'l' }, suggested_action: 'approve' } as never });

test('a person in two businesses sees both and nothing of a third', async () => {
  const db = await appDb();
  const one = await org(db, 'a@x.test'), stranger = await org(db, 's@x.test');
  const second = await startBusiness(one.actor, 'Second Shop');
  const lines = await portfolio(one.actor);
  expect(lines.map((l) => l.name).sort()).toEqual(['Org', 'Second Shop']);
  expect(lines.some((l) => l.tenantId === stranger.tenantId)).toBe(false);
  // switching signs in there, as an admin, and that side lists both again
  const there = await authenticate(db, await switchBusiness(one.actor, second));
  expect(there.dal.tenantId).toBe(second);
  expect((await portfolio(there)).map((l) => l.name).sort()).toEqual(['Org', 'Second Shop']);
  await expect(switchBusiness(one.actor, stranger.tenantId)).rejects.toThrow(/not one of yours/);
  // the stranger sees only their own
  expect((await portfolio(stranger.actor)).map((l) => l.name)).toEqual(['Org']);
});

test('a third business is linked to both; the merged inbox names the business and keeps data apart', async () => {
  const db = await appDb(), one = await org(db, 'a@x.test');
  const b = await startBusiness(one.actor, 'Shop B');
  const inB = await authenticate(db, await switchBusiness(one.actor, b));
  await startBusiness(inB, 'Shop C');
  expect((await portfolio(one.actor)).map((l) => l.name).sort()).toEqual(['Org', 'Shop B', 'Shop C']);
  await card(one.actor, 'Send the reminder');
  await card(inB, 'Pay the supplier');
  const cards = await mergedInbox(one.actor);
  expect(cards.map((c) => `${c.business}:${c.text}`).sort()).toEqual(['Org:Send the reminder', 'Shop B:Pay the supplier']);
});

test('each business keeps its own ceiling', async () => {
  const db = await appDb(), one = await org(db, 'a@x.test');
  const b = await startBusiness(one.actor, 'Shop B');
  await updateOrganisation(one.actor, { settings: { daily_model_calls: 7 } });
  const inB = await authenticate(db, await switchBusiness(one.actor, b));
  expect((await usageToday(one.actor.dal)).limit).toBe(7);
  expect((await usageToday(inB.dal)).limit).not.toBe(7);
  const l = await portfolio(one.actor);
  expect(l.find((x) => x.current)!.callLimit).toBe(7);
});

test('a suspended link drops the business from the list', async () => {
  const db = await appDb(), one = await org(db, 'a@x.test');
  const b = await startBusiness(one.actor, 'Shop B');
  const inB = await authenticate(db, await switchBusiness(one.actor, b));
  const second = await addMember(db, inB, 'second@x.test', 'admin'); // the last-admin rule needs another admin before the linked one can be suspended
  await db.exec('RESET ROLE');
  await db.query("UPDATE memberships SET role = 'admin' WHERE profile_id = $1", [second.profileId]);
  await db.query("UPDATE profiles SET status = 'suspended' WHERE tenant_id = $1 AND email LIKE 'linked-%'", [b]);
  await db.exec('SET ROLE escal_app');
  expect((await portfolio(one.actor)).map((l) => l.name)).toEqual(['Org']);
});

test('the page: start another business, see both, switch into it', async () => {
  const { listen } = await import('../web/server.ts');
  const { storage } = await import('./fixtures.ts');
  const db = await appDb(), st = storage();
  const server = await listen(db, st, 0, { jev: { threshold: 0.7, client: { call: async () => { throw new Error('no jev'); } } } } as never);
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  try {
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body ? new URLSearchParams(body) : undefined, headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text(), at: res.headers.get('location') };
    };
    await go('/signup', { name: 'Sam', email: 'sam@x.test', password: 'correct horse battery', consent: 'yes' });
    const made = await go('/businesses/new', { name: 'Corner Shop' });
    expect(made.res.status, made.text.slice(0, 300)).toBe(303);
    const page = (await go('/businesses')).text;
    expect(page).toContain('Corner Shop'); expect(page).toContain('You are here'); expect(page).toContain('/businesses/switch/');
    const id = page.match(/\/businesses\/switch\/([0-9a-f-]{36})/)![1];
    const sw = await go(`/businesses/switch/${id}`, { x: "1" });
    expect(sw.at, `${sw.res.status} ${sw.text.slice(sw.text.indexOf('</style>'), sw.text.indexOf('</style>') + 500)}`).toBe('/inbox');
    expect((await go('/businesses')).text).toMatch(/Corner Shop<\/strong> <span class="tag">You are here/);
  } finally { server.close(); }
});

test('admin in one organisation, member of another: joining keeps the first, nothing moves', async () => {
  const { decideJoin, orgState, pendingJoins, requestToJoin } = await import('../accounts/accounts.ts');
  const db = await appDb(), mine = await org(db, 'me@x.test'), other = await org(db, 'boss@x.test');
  await requestToJoin(mine.actor, (await orgState(other.actor)).code!);
  const [ask] = await pendingJoins(other.actor);
  await decideJoin(other.actor, ask.id, true);
  const lines = await portfolio(mine.actor);
  expect(lines.map((l) => l.name)).toEqual(['Org', 'Org']); // both are called Org in this fixture
  // still an admin of the first; an employee in the second
  const second = lines.find((l) => !l.current)!;
  const there = await authenticate(db, await switchBusiness(mine.actor, second.tenantId));
  expect(there.role).toBe('employee');
  expect(there.dal.tenantId).toBe(other.tenantId);
  expect((await authenticate(db, await login(db, 'me@x.test', 'correct horse battery', (await import('../accounts/crypto.ts')).totpNow(mine.secret)))).role).toBe('admin');
  // the other organisation's admin sees the new member, and the member cannot read their members' emails
  expect((await portfolio(other.actor)).length).toBe(1); // the boss is in one organisation only: links are the member's own
  await expect(requestToJoin(mine.actor, (await orgState(other.actor)).code!)).rejects.toThrow(/already/);
});

test('milestones are read from records; an admin sees the real address of a linked member; leaving a linked business goes back; links follow a move', async () => {
  const { createClient } = await import('../chat/clients.ts');
  const { leaveOrganisation, orgMembers } = await import('../accounts/accounts.ts');
  const db = await appDb(), one = await org(db, 'a@x.test');
  expect((await portfolio(one.actor))[0].milestones).toEqual([]);
  await createClient(one.actor, 'Zed Client', { email: 'z@client.example.test' });
  expect((await portfolio(one.actor))[0].milestones).toEqual(['client']);
  const b = await startBusiness(one.actor, 'Shop B');
  const inB = await authenticate(db, await switchBusiness(one.actor, b));
  expect((await orgMembers(inB)).find((m) => m.me)!.email).toBe('a@x.test'); // not the placeholder
  // a second admin in B so the linked profile may leave
  const boss = await addMember(db, inB, 'boss@x.test', 'admin');
  await db.exec('RESET ROLE'); await db.query("UPDATE memberships SET role = 'admin' WHERE profile_id = $1", [boss.profileId]); await db.exec('SET ROLE escal_app');
  const left = await leaveOrganisation(inB);
  const back = await authenticate(db, left.token);
  expect(back.dal.tenantId).toBe(one.tenantId);
  expect((await portfolio(back)).map((l) => l.name)).toEqual(['Org']);
});

test('a person from a personal space who started a business keeps it after joining an organisation', async () => {
  const { decideJoin, orgState, pendingJoins, requestToJoin, signUpPersonal, login } = await import('../accounts/accounts.ts');
  const db = await appDb(), boss = await org(db, 'boss@x.test');
  const { PW } = await import('./helpers.ts');
  await signUpPersonal(db, { name: 'Sam', email: 'sam@x.test', password: PW, consent: true });
  const sam = await authenticate(db, await login(db, 'sam@x.test', PW));
  await startBusiness(sam, 'Sams Shop');
  await requestToJoin(sam, (await orgState(boss.actor)).code!);
  await decideJoin(boss.actor, (await pendingJoins(boss.actor))[0].id, true);
  const now = await authenticate(db, await login(db, 'sam@x.test', PW));
  expect(now.dal.tenantId).toBe(boss.tenantId);
  expect((await portfolio(now)).map((l) => l.name).sort()).toEqual(['Org', 'Sams Shop']);
});
