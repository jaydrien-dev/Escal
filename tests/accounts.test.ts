import { expect, test } from 'vitest';
import {
  acceptInvite, acceptRoleOffer, adminWarning, assign, authenticate, changeRole, CONFIG, confirmMfa, invite, login,
  logout, logoutEverywhere, reinstate, signUp, startMfa, suspend, visibleAssignments, type Actor,
} from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { listAudit } from '../audit/audit.ts';
import { asOwner, appDb } from './helpers.ts';

const PW = 'correct horse battery';
const consent = true;

type Db = Awaited<ReturnType<typeof appDb>>;

// An organisation whose admin has MFA on and a verified session.
async function org(db: Db, email = 'a@x.test') {
  const { tenantId, profileId } = await signUp(db, { orgName: 'Org', name: 'Admin', email, password: PW, consent });
  let actor = await authenticate(db, await login(db, email, PW));
  const secret = await startMfa(actor);
  await confirmMfa(actor, totpNow(secret));
  actor = await authenticate(db, await login(db, email, PW, totpNow(secret)));
  return { tenantId, profileId, actor, secret };
}

async function addMember(db: Db, admin: Actor, email: string, role: 'admin' | 'employee') {
  const token = await invite(admin, email, role);
  const { profileId } = await acceptInvite(db, token, { name: email, password: PW, consent });
  return { profileId, token: await login(db, email, PW) };
}

test('last admin cannot be removed, suspended or demoted: service layer', async () => {
  const db = await appDb();
  const { profileId, actor } = await org(db);
  await expect(changeRole(actor, profileId, 'employee')).rejects.toThrow(/last active admin/);
  await expect(suspend(actor, profileId)).rejects.toThrow(/last active admin/);
});

test('last admin cannot be removed, suspended or demoted: database', async () => {
  const db = await appDb();
  const { profileId } = await org(db);
  await expect(db.query("UPDATE memberships SET role = 'employee'")).rejects.toThrow(/last active admin/);
  await expect(db.query("UPDATE profiles SET status = 'suspended'")).rejects.toThrow(/last active admin/);
  await asOwner(db);
  await expect(db.query('DELETE FROM memberships')).rejects.toThrow(/last active admin/);
  await expect(db.query('DELETE FROM profiles')).rejects.toThrow(/last active admin/);
  expect(profileId).toBeTruthy();
});

test('with a second admin the first can be demoted, and then the second is protected', async () => {
  const db = await appDb();
  const { profileId, actor } = await org(db);
  const two = await addMember(db, actor, 'b@x.test', 'admin');
  await changeRole(actor, profileId, 'employee');
  await expect(db.query("UPDATE memberships SET role = 'employee'")).rejects.toThrow(/last active admin/);
  expect(two.profileId).toBeTruthy();
});

test('one organisation cannot read or change another', async () => {
  const db = await appDb();
  const a = await org(db, 'a@x.test');
  const b = await org(db, 'b@x.test');
  expect((await a.actor.dal.find('profiles')).map((p) => (p as { id: string }).id)).toEqual([a.profileId]);
  await expect(suspend(a.actor, b.profileId)).rejects.toThrow(/no such member/);
  await expect(changeRole(a.actor, b.profileId, 'employee')).rejects.toThrow(/no such member/);
  expect(await b.actor.dal.find('audit_log', { entity: `profile:${a.profileId}` })).toHaveLength(0);
});

test('a suspended profile is blocked on the next request', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const emp = await addMember(db, actor, 'e@x.test', 'employee');
  await authenticate(db, emp.token);
  await suspend(actor, emp.profileId);
  await expect(authenticate(db, emp.token)).rejects.toThrow(/suspended/);
  await expect(login(db, 'e@x.test', PW)).rejects.toThrow(/invalid credentials/);
});

test('an expired invitation cannot be accepted', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const now = new Date();
  const token = await invite(actor, 'late@x.test', 'employee', now);
  const later = new Date(now.getTime() + (CONFIG.inviteTtlHours + 1) * 3600000);
  await expect(acceptInvite(db, token, { name: 'L', password: PW, consent }, later)).rejects.toThrow(/expired/);
  await acceptInvite(db, token, { name: 'L', password: PW, consent }, now);
  await expect(acceptInvite(db, token, { name: 'L', password: PW, consent })).rejects.toThrow(/invalid invitation/);
});

test('an admin without MFA cannot complete an admin action', async () => {
  const db = await appDb();
  await signUp(db, { orgName: 'Org', name: 'A', email: 'n@x.test', password: PW, consent });
  const actor = await authenticate(db, await login(db, 'n@x.test', PW));
  await expect(invite(actor, 'e@x.test', 'employee')).rejects.toThrow(/mfa required/);
  const secret = await startMfa(actor);
  await expect(invite(actor, 'e@x.test', 'employee')).rejects.toThrow(/mfa required/);
  await confirmMfa(actor, totpNow(secret));
  await expect(invite(await authenticate(db, await login(db, 'n@x.test', PW, totpNow(secret))), 'e@x.test', 'employee'))
    .resolves.toBeTruthy();
  await expect(login(db, 'n@x.test', PW)).rejects.toThrow(/mfa code required/);
});

test('each account change appears in the audit log', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const emp = await addMember(db, actor, 'e@x.test', 'employee');
  await assign(actor, emp.profileId, 'step_type', 'extract');
  await changeRole(actor, emp.profileId, 'admin');
  await acceptRoleOffer(await authenticate(db, emp.token));
  await suspend(actor, emp.profileId);
  await reinstate(actor, emp.profileId);
  const actions = (await listAudit(actor.dal)).map((r) => (r as { action: string }).action);
  for (const a of ['org.created', 'profile.joined', 'mfa.enabled', 'invitation.created', 'invitation.accepted',
    'assignment.added', 'role.offered', 'role.changed', 'profile.suspended', 'profile.reinstated']) expect(actions).toContain(a);
});

test('employees see only what is assigned; step types are validated', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const e1 = await addMember(db, actor, 'e1@x.test', 'employee');
  const e2 = await addMember(db, actor, 'e2@x.test', 'employee');
  await assign(actor, e1.profileId, 'step_type', 'draft');
  await assign(actor, e2.profileId, 'workflow', 'wf-1');
  await expect(assign(actor, e1.profileId, 'step_type', 'delete_everything')).rejects.toThrow(/unknown step type/);
  expect(await visibleAssignments(await authenticate(db, e1.token))).toEqual([{ kind: 'step_type', ref: 'draft' }]);
  expect(await visibleAssignments(actor)).toBeNull();
  await expect(assign(await authenticate(db, e1.token), e1.profileId, 'step_type', 'send')).rejects.toThrow(/admin only/);
});

test('sessions: idle timeout and device logout', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const t = await login(db, 'a@x.test', PW, undefined, new Date()).catch(() => null);
  expect(t).toBeNull(); // MFA is on, so a password alone is not enough
  const emp = await addMember(db, actor, 'e@x.test', 'employee');
  const idle = new Date(Date.now() + (CONFIG.sessionIdleMinutes + 1) * 60000);
  await expect(authenticate(db, emp.token, idle)).rejects.toThrow(/not signed in/);
  const e = await authenticate(db, await login(db, 'e@x.test', PW));
  await logout(e);
  await expect(authenticate(db, emp.token)).resolves.toBeTruthy();
  const second = await login(db, 'e@x.test', PW);
  await logoutEverywhere(await authenticate(db, second));
  await expect(authenticate(db, emp.token)).rejects.toThrow(/not signed in/);
  await expect(authenticate(db, second)).rejects.toThrow(/not signed in/);
});

test('single-admin warning does not block; password is hashed; consent is required', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  expect(await adminWarning(actor.dal)).toMatch(/Only one admin/);
  await addMember(db, actor, 'b@x.test', 'admin');
  expect(await adminWarning(actor.dal)).toBeNull();
  const [p] = await actor.dal.find<{ password_hash: string; consented_at: Date; notice_version: string }>('profiles');
  expect(p.password_hash).toMatch(/^argon2id\$/);
  expect(p.password_hash).not.toContain(PW);
  expect(p.notice_version).toBe('placeholder-0');
  await expect(signUp(db, { orgName: 'X', name: 'X', email: 'c@x.test', password: PW, consent: false })).rejects.toThrow(/consent/);
  await expect(signUp(db, { orgName: 'X', name: 'X', email: 'a@x.test', password: PW, consent })).rejects.toThrow(/in use/);
});

test('promotion to admin needs the employee to accept; an expired offer cannot be accepted', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const e = await addMember(db, actor, 'e@x.test', 'employee');
  const now = new Date();
  expect(await changeRole(actor, e.profileId, 'admin', now)).toBe('offered');
  const emp = await authenticate(db, e.token);
  expect(emp.role).toBe('employee');
  await expect(acceptRoleOffer(emp, new Date(now.getTime() + (CONFIG.inviteTtlHours + 1) * 3600000))).rejects.toThrow(/no open role offer/);
  await acceptRoleOffer(emp);
  expect((await authenticate(db, e.token)).role).toBe('admin');
  await expect(acceptRoleOffer(emp)).rejects.toThrow(/no open role offer/);
  await expect(acceptRoleOffer(actor)).rejects.toThrow(/no open role offer/);
});

test('an admin can reinstate a suspended profile; employees cannot', async () => {
  const db = await appDb();
  const { actor } = await org(db);
  const e = await addMember(db, actor, 'e@x.test', 'employee');
  await suspend(actor, e.profileId);
  await expect(authenticate(db, e.token)).rejects.toThrow(/suspended/);
  await reinstate(actor, e.profileId);
  await expect(authenticate(db, e.token)).resolves.toBeTruthy();
  await expect(reinstate(await authenticate(db, e.token), e.profileId)).rejects.toThrow(/admin only/);
});
