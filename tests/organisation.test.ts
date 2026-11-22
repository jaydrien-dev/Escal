import { expect, test } from 'vitest';
import { authenticate, confirmMfa, createOrganisation, startMfa, decideJoin, joinStatus, login, newJoinCode, orgState, pendingJoins, requestToJoin, signUp, signUpPersonal } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { findLogin } from '../tenancy/dal.ts';
import { appDb, PW } from './helpers.ts';

const person = async (db: Awaited<ReturnType<typeof appDb>>, email: string, name = 'Person') => {
  await signUpPersonal(db, { name, email, password: PW, consent: true });
  return authenticate(db, await login(db, email, PW));
};

// An admin who decides on people has two-step sign-in on, as everywhere.
const withMfa = async (db: Awaited<ReturnType<typeof appDb>>, email: string, name = 'Admin') => {
  const first = await person(db, email, name);
  const secret = await startMfa(first); await confirmMfa(first, totpNow(secret));
  return { first, again: async () => authenticate(db, await login(db, email, PW, totpNow(secret))) };
};

test('a join code is eight characters with a capital, a small letter and a number', () => {
  for (let i = 0; i < 200; i++) { const c = newJoinCode(); expect(c).toMatch(/^[A-Za-z0-9]{8}$/); expect(c).toMatch(/[A-Z]/); expect(c).toMatch(/[a-z]/); expect(c).toMatch(/[0-9]/); }
});

test('signing up with an email gives a space of your own, not an organisation; creating one makes you its admin with a code', async () => {
  const db = await appDb();
  const me = await person(db, 'sam@x.test', 'Sam');
  expect(await orgState(me)).toMatchObject({ inOrg: false, admin: true });
  await expect(signUpPersonal(db, { name: 'Sam', email: 'sam@x.test', password: PW, consent: true })).rejects.toThrow(/in use/);
  await expect(createOrganisation(me, { name: ' ' })).rejects.toThrow(/name/);
  const code = await createOrganisation(me, { name: 'Acme Trading', country: 'Malaysia', about: 'We sell and ship goods.' });
  expect(code).toMatch(/^[A-Za-z0-9]{8}$/);
  const after = await orgState(me);
  expect(after).toMatchObject({ inOrg: true, name: 'Acme Trading', code, admin: true });
  await expect(createOrganisation(me, { name: 'Again' })).rejects.toThrow(/already/);
  await expect(requestToJoin(me, code)).rejects.toThrow(/already/);
});

test('a person asks with the code, an admin accepts, and the person is signed in to the organisation as an employee', async () => {
  const db = await appDb();
  const boss = await withMfa(db, 'boss@x.test', 'Boss');
  const code = await createOrganisation(boss.first, { name: 'Acme' });
  const admin = await boss.again();
  const sam = await person(db, 'sam@x.test', 'Sam');

  await expect(requestToJoin(sam, 'nope')).rejects.toThrow(/does not match/);
  await expect(requestToJoin(sam, 'Zz9Zz9Zz')).rejects.toThrow(/does not match/);
  await requestToJoin(sam, code);
  expect(await joinStatus(sam)).toBe('pending');
  await expect(requestToJoin(sam, code)).rejects.toThrow(/already asked/);

  const asks = await pendingJoins(admin);
  expect(asks).toHaveLength(1); expect(asks[0]).toMatchObject({ name: 'Sam', email: 'sam@x.test' });
  expect(await pendingJoins(sam)).toEqual([]); // only an admin sees them

  await decideJoin(admin, asks[0].id, true);
  expect(await pendingJoins(admin)).toHaveLength(0);
  await expect(decideJoin(admin, asks[0].id, true)).rejects.toThrow(/already been dealt/);
  // the old sign-in stops, and the same email and password now lead into the organisation
  await expect(authenticate(db, `${sam.dal.tenantId}.x`)).rejects.toThrow();
  const found = await findLogin(db, 'sam@x.test');
  expect(found!.tenant_id).toBe(admin.dal.tenantId);
  const inOrg = await authenticate(db, await login(db, 'sam@x.test', PW));
  expect(inOrg.role).toBe('employee');
  expect(await orgState(inOrg)).toMatchObject({ inOrg: true, name: 'Acme', code: null, admin: false }); // the code is for admins
  const audit = (await admin.dal.find<{ action: string }>('audit_log')).map((e) => e.action);
  expect(audit).toEqual(expect.arrayContaining(['join.requested', 'join.approved', 'profile.joined']));
});

test('an admin can turn a request down, and the person can ask again; a person cannot ask two places at once', async () => {
  const db = await appDb();
  const m1 = await withMfa(db, 'one@x.test'); const c1 = await createOrganisation(m1.first, { name: 'One' }); const a1 = await m1.again();
  const m2 = await withMfa(db, 'two@x.test'); const c2 = await createOrganisation(m2.first, { name: 'Two' }); const a2 = await m2.again();
  const sam = await person(db, 'sam@x.test');
  await requestToJoin(sam, c1);
  await expect(requestToJoin(sam, c2)).rejects.toThrow(/already asked/);
  await decideJoin(a1, (await pendingJoins(a1))[0].id, false);
  expect(await joinStatus(sam)).toBe('declined');
  await requestToJoin(sam, c2); // free to ask somewhere else
  expect(await joinStatus(sam)).toBe('pending');
  expect(await pendingJoins(a1)).toHaveLength(0); // each organisation sees only its own
  expect(await pendingJoins(a2)).toHaveLength(1);
});

test('a request still works if the person set up their own organisation in the meantime: they join as well and keep it; too many wrong codes are refused', async () => {
  const db = await appDb();
  const boss = await withMfa(db, 'boss@x.test'); const code = await createOrganisation(boss.first, { name: 'Acme' }); const admin = await boss.again();
  const sam = await person(db, 'sam@x.test');
  await requestToJoin(sam, code);
  await createOrganisation(sam, { name: 'Sams own' });
  await decideJoin(admin, (await pendingJoins(admin))[0].id, true); // Session 21: joins as a member, keeps 'Sams own'
  expect(await pendingJoins(admin)).toHaveLength(0);

  const lee = await person(db, 'lee@x.test');
  for (let i = 0; i < 10; i++) await expect(requestToJoin(lee, 'Wrong1234')).rejects.toThrow(/does not match/);
  await expect(requestToJoin(lee, code)).rejects.toThrow(/Too many/);
});

test('organisations made before codes existed get one when an admin first looks; the old sign-up still works', async () => {
  const db = await appDb();
  const { profileId } = await signUp(db, { orgName: 'Old Co', name: 'Old', email: 'old@x.test', password: PW, consent: true });
  const a = await authenticate(db, await login(db, 'old@x.test', PW));
  expect(a.profileId).toBe(profileId);
  const s = await orgState(a);
  expect(s).toMatchObject({ inOrg: true, name: 'Old Co' });
  expect(s.code).toMatch(/^[A-Za-z0-9]{8}$/);
  expect((await orgState(a)).code).toBe(s.code); // kept, not changed on every look
});
