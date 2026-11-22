import { randomInt, randomUUID } from 'node:crypto';
import { seal, unseal } from '../integrations/secrets.ts';
import { appendAudit } from '../audit/audit.ts';
import { createTenant, findLogin, requestsBy, setTenant, tenantByCode, tenantInfo, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { hashPassword, newSecret, newTotpSecret, sha256, verifyPassword, verifyTotp } from './crypto.ts';

// Placeholders. Both values are TBD for the founder ([OPEN] in spec 9A.3 and 9A.4).
export const CONFIG = { inviteTtlHours: 72, sessionIdleMinutes: 30 };

// [VERIFY] Placeholder text, not legal text. UI string keys (ms, zh) come with Session 11.
export const NOTICE = {
  version: 'placeholder-0',
  text: '[VERIFY] We store your name, work email and phone to run your account. Placeholder only.',
};

export type Role = 'admin' | 'employee';
export class AccountError extends Error {}

export interface Actor {
  dal: TenantDal;
  profileId: string;
  role: Role;
  mfaEnabled: boolean;
  mfaVerified: boolean;
  sessionId: string;
}

interface Profile {
  id: string; name: string; email: string; contact_email?: string | null; status: string; password_hash: string;
  mfa_secret: string | null; mfa_enabled: boolean;
}
interface Membership { profile_id: string; role: Role }

const MIN_PASSWORD = 10;
// ponytail: dummy hash so unknown emails cost the same as wrong passwords
const DUMMY = hashPassword('x');

const fail = (m: string): never => { throw new AccountError(m); };
const iso = (d: Date) => d.toISOString();

function checkNewProfile(email: string, password: string, consent: boolean) {
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) fail('invalid email');
  if (password.length < MIN_PASSWORD) fail(`password must be at least ${MIN_PASSWORD} characters`);
  if (!consent) fail('consent to the privacy notice is required');
}

async function addProfile(
  dal: TenantDal, role: Role,
  p: { name: string; email: string; password: string; language?: string; phone?: string },
  now: Date,
): Promise<string> {
  const id = randomUUID();
  await dal.insert('profiles', {
    id, name: p.name, email: p.email.toLowerCase(), phone: p.phone ?? null, language: p.language ?? 'en',
    password_hash: hashPassword(p.password), notice_version: NOTICE.version, consented_at: iso(now),
  });
  await dal.insert('memberships', { profile_id: id, role });
  await appendAudit(dal, {
    actor: id, action: 'profile.joined', entity: `profile:${id}`,
    after: { role, notice_version: NOTICE.version },
  });
  return id;
}

// Creator becomes the first admin.
// ponytail: no transaction; a duplicate email race leaves an empty organisation. Wrap in a transaction with the real DB driver.
export async function signUp(
  db: Queryable,
  a: { orgName: string; name: string; email: string; password: string; consent: boolean; language?: string; phone?: string },
  now = new Date(),
) {
  checkNewProfile(a.email, a.password, a.consent);
  if (await findLogin(db, a.email.toLowerCase())) fail('email already in use');
  const tenantId = await createTenant(db, a.orgName);
  const dal = new TenantDal(db, tenantId);
  const profileId = await addProfile(dal, 'admin', a, now);
  await appendAudit(dal, { actor: profileId, action: 'org.created', entity: `tenant:${tenantId}`, after: { name: a.orgName } });
  return { tenantId, profileId };
}

// Sign-up with just an email (17 Nov 2026): the person gets a space of their own, as its admin, and the platform works at once. They create an organisation or ask to join one later
// (organisation page). ponytail: same no-transaction caveat as signUp.
export async function signUpPersonal(db: Queryable, a: { name: string; email: string; password: string; consent: boolean; language?: string; phone?: string }, now = new Date()) {
  const name = a.name.trim();
  if (!name) fail('name is required');
  checkNewProfile(a.email, a.password, a.consent);
  if (await findLogin(db, a.email.toLowerCase())) fail('email already in use');
  const tenantId = await createTenant(db, name, true);
  const dal = new TenantDal(db, tenantId);
  const profileId = await addProfile(dal, 'admin', { ...a, name }, now);
  await appendAudit(dal, { actor: profileId, action: 'profile.signed_up', entity: `profile:${profileId}` });
  return { tenantId, profileId };
}

// --- organisations: set one up, a code to join it, a request an admin decides (17 Nov 2026) ----------------------------------------------------------------------------------
const CODE_CAPITALS = 'ABCDEFGHJKLMNPQRSTUVWXYZ', CODE_SMALL = 'abcdefghjkmnpqrstuvwxyz', CODE_DIGITS = '23456789'; // no 0/O/1/l/I: easy to read out loud
/** Eight characters with at least one capital, one small letter and one number. */
export function newJoinCode(): string {
  const pick = (s: string) => s[randomInt(s.length)];
  const all = CODE_CAPITALS + CODE_SMALL + CODE_DIGITS;
  const chars = [pick(CODE_CAPITALS), pick(CODE_SMALL), pick(CODE_DIGITS), ...Array.from({ length: 5 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}
export const JOIN_CODE = /^[A-Za-z0-9]{8}$/;

export interface OrgState { inOrg: boolean; name: string; code: string | null; admin: boolean }
/** Whether this person is in an organisation yet. An admin of an organisation that has no code yet gets one (organisations made before codes existed). */
export async function orgState(a: Actor): Promise<OrgState> {
  const info = (await tenantInfo(a.dal.db, a.dal.tenantId))!;
  if (info.personal) return { inOrg: false, name: info.name, code: null, admin: a.role === 'admin' };
  let code = info.join_code;
  if (!code && a.role === 'admin') code = await giveCode(a);
  return { inOrg: true, name: info.name, code: a.role === 'admin' ? code : null, admin: a.role === 'admin' };
}
async function giveCode(a: Actor): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = newJoinCode();
    try { await setTenant(a.dal.db, a.dal.tenantId, { join_code: code }); return code; } catch { /* the code is taken: try another */ }
  }
  return fail('could not make a code, try again');
}

/** Turns the person's own space into an organisation. They are already its admin. */
export async function createOrganisation(a: Actor, d: { name: string; country?: string; about?: string }): Promise<string> {
  if (a.role !== 'admin') fail('Only the admin of your own space can set up an organisation.'); // no two-step check here: the person is on their own, and sets it up before anyone else is in
  const info = (await tenantInfo(a.dal.db, a.dal.tenantId))!;
  if (!info.personal) fail('You are already in an organisation.');
  const name = d.name.trim().slice(0, 80);
  if (name.length < 2) fail('Give the organisation a name.');
  const code = await giveCode(a);
  await setTenant(a.dal.db, a.dal.tenantId, { name, personal: false });
  const [row] = await a.dal.find<{ id: string; settings: Record<string, unknown> | null }>('organisations');
  const patch = { ...(d.country?.trim() ? { country: d.country.trim().slice(0, 60) } : {}), settings: { ...(row?.settings ?? {}), ...(d.about?.trim() ? { mandate: d.about.trim().slice(0, 600) } : {}) } };
  if (row) await a.dal.update('organisations', patch, { id: row.id }); else await a.dal.insert('organisations', { id: randomUUID(), ...patch });
  await appendAudit(a.dal, { actor: a.profileId, action: 'org.set_up', entity: `tenant:${a.dal.tenantId}`, after: { name } });
  return code;
}

export type JoinStatus = 'none' | 'pending' | 'declined';
/** The asker's side: is a request waiting, or was the last one turned down? */
export async function joinStatus(a: Actor): Promise<JoinStatus> {
  const last = (await requestsBy(a.dal.db, a.profileId))[0];
  return !last ? 'none' : last.status === 'pending' ? 'pending' : last.status === 'declined' ? 'declined' : 'none';
}

const TRIES = 10;
/** Asks to join the organisation with this code. Only someone who is not in an organisation yet can ask; an admin of that organisation decides. */
export async function requestToJoin(a: Actor, rawCode: string, now = new Date()): Promise<void> {
  // someone already in an organisation may ask too: they join as well and keep the one they have
  if (await joinStatus(a) === 'pending') fail('You already asked. Waiting for an admin.');
  const recent = (await a.dal.find<{ actor: string; at: Date | string }>('audit_log', { action: 'join.code_failed' })).filter((e) => e.actor === a.profileId && now.getTime() - +new Date(e.at) < 3_600_000);
  if (recent.length >= TRIES) fail('Too many tries. Please wait a while and try again.');
  const code = rawCode.trim();
  const target = JOIN_CODE.test(code) ? await tenantByCode(a.dal.db, code) : undefined;
  if (target && await (await import('./portfolio.ts')).inBusiness(a, target.id)) fail('You are already in this organisation.');
  if (!target) { await appendAudit(a.dal, { actor: a.profileId, action: 'join.code_failed', entity: `profile:${a.profileId}` }); return fail('That code does not match an organisation. Check it and try again.'); }
  const [me] = await a.dal.find<Profile>('profiles', { id: a.profileId });
  const to = new TenantDal(a.dal.db, target.id);
  const id = randomUUID();
  await to.insert('join_requests', { id, profile_id: a.profileId, from_tenant_id: a.dal.tenantId, name: me.name, email: me.email, status: 'pending' });
  await appendAudit(to, { actor: a.profileId, action: 'join.requested', entity: `join_request:${id}`, after: { name: me.name } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'join.sent', entity: `join_request:${id}` });
}

/** The asker takes their request back. */
export async function cancelJoin(a: Actor, now = new Date()): Promise<void> {
  const last = (await requestsBy(a.dal.db, a.profileId))[0];
  if (!last || last.status !== 'pending') fail('There is no request to cancel.');
  const to = new TenantDal(a.dal.db, last.tenant_id);
  await to.update('join_requests', { status: 'cancelled', decided_at: iso(now), decided_by: a.profileId }, { id: last.id });
  await appendAudit(to, { actor: a.profileId, action: 'join.cancelled', entity: `join_request:${last.id}` });
  await appendAudit(a.dal, { actor: a.profileId, action: 'join.cancelled', entity: `join_request:${last.id}` });
}

/** An admin makes a new code; the old one stops working at once. People already waiting stay on the list. */
export async function refreshJoinCode(a: Actor): Promise<string> {
  await requireAdmin(a);
  const info = (await tenantInfo(a.dal.db, a.dal.tenantId))!;
  if (info.personal) fail('Set up the organisation first.');
  const code = await giveCode(a);
  await appendAudit(a.dal, { actor: a.profileId, action: 'org.code_refreshed', entity: `tenant:${a.dal.tenantId}` });
  return code;
}

export interface Member { id: string; name: string; email: string | null; role: Role; status: 'active' | 'suspended'; lastSeen: Date | null; me: boolean }
/** Everyone in the organisation, admins first. Only an admin sees email addresses. Activity is the latest time any of their sign-ins was used. */
export async function orgMembers(a: Actor): Promise<Member[]> {
  const profiles = await a.dal.find<Profile>('profiles');
  const roles = new Map((await a.dal.find<Membership>('memberships')).map((m) => [m.profile_id, m.role]));
  const seen = new Map<string, number>();
  for (const s of await a.dal.find<{ profile_id: string; last_seen: Date | string }>('sessions')) seen.set(s.profile_id, Math.max(seen.get(s.profile_id) ?? 0, +new Date(s.last_seen)));
  return profiles.filter((p) => roles.has(p.id)).map((p) => ({
    id: p.id, name: p.name, email: a.role === 'admin' ? (p.contact_email ?? p.email) : null, role: roles.get(p.id)!, status: p.status === 'active' ? 'active' as const : 'suspended' as const,
    lastSeen: seen.has(p.id) ? new Date(seen.get(p.id)!) : null, me: p.id === a.profileId,
  })).filter((m) => !m.email?.endsWith('@moved.invalid')).sort((x, y) => (x.role === y.role ? x.name.localeCompare(y.name) : x.role === 'admin' ? -1 : 1));
}

/** The person leaves: they get a space of their own again (same email, password and two-step sign-in), and their place here is closed, not deleted. Returns the new sign-in. */
export async function leaveOrganisation(a: Actor, now = new Date()): Promise<{ token: string; orgName: string }> {
  const info = (await tenantInfo(a.dal.db, a.dal.tenantId))!;
  if (info.personal) fail('You are not in an organisation.');
  const mine = (await orgMembers(a)).find((m) => m.me)!;
  const others = (await orgMembers(a)).filter((m) => !m.me && m.role === 'admin' && m.status === 'active');
  if (mine.role === 'admin' && !others.length) fail('You are the only admin. Make someone else an admin first, then leave.'); // the last-admin rule
  const [p] = await a.dal.find<Profile & { phone: string | null; language: string; notice_version: string; consented_at: Date | string }>('profiles', { id: a.profileId });
  if (p.email.endsWith('@linked.invalid')) return (await import('./portfolio.ts')).leaveLinked(a, now); // joined from another business: go back to it, no new space
  const email = p.email;
  await a.dal.update('profiles', { email: `moved-${randomUUID()}@moved.invalid` }, { id: p.id });
  const tenantId = await createTenant(a.dal.db, p.name, true);
  const dal = new TenantDal(a.dal.db, tenantId);
  const newId = randomUUID();
  try {
    await dal.insert('profiles', {
      id: newId, name: p.name, email, phone: p.phone, language: p.language, password_hash: p.password_hash,
      mfa_secret: p.mfa_secret ? seal(openSecret(p.mfa_secret, a.dal.tenantId), tenantId) : null, mfa_enabled: p.mfa_enabled,
      notice_version: p.notice_version, consented_at: iso(new Date(p.consented_at)),
    });
    await dal.insert('memberships', { profile_id: newId, role: 'admin' });
  } catch (e) { await a.dal.update('profiles', { email }, { id: p.id }); throw e; }
  const secret = newSecret();
  await dal.insert('sessions', { id: sha256(secret), profile_id: newId, mfa_verified: a.mfaVerified, last_seen: iso(now) });
  await a.dal.update('sessions', { revoked: true }, { profile_id: p.id });
  await a.dal.update('profiles', { status: 'suspended' }, { id: p.id }); // the database refuses this for the last active admin
  await (await import('./portfolio.ts')).followLinks(a.dal.db, a.dal.tenantId, p.id, dal, newId);
  await appendAudit(a.dal, { actor: p.id, action: 'profile.left', entity: `profile:${p.id}`, after: { to: tenantId } });
  await appendAudit(dal, { actor: newId, action: 'profile.joined', entity: `profile:${newId}`, after: { role: 'admin', via: 'left_organisation' } });
  return { token: `${tenantId}.${secret}`, orgName: info.name };
}

export interface JoinAsk { id: string; name: string; email: string; at: Date | string }
/** What an admin is asked to decide: the people waiting to join. */
export async function pendingJoins(a: Actor): Promise<JoinAsk[]> {
  if (a.role !== 'admin') return [];
  return (await a.dal.find<{ id: string; name: string; email: string; status: string; created_at: Date | string }>('join_requests', { status: 'pending' })).map((r) => ({ id: r.id, name: r.name, email: r.email, at: r.created_at }));
}

/** An admin accepts or turns down a request. Accepting moves the person, with their sign-in, into this organisation as an employee. */
export async function decideJoin(a: Actor, id: string, accept: boolean, now = new Date()): Promise<void> {
  await requireAdmin(a);
  const [req] = await a.dal.find<{ id: string; profile_id: string; from_tenant_id: string; name: string; email: string; status: string }>('join_requests', { id });
  if (!req || req.status !== 'pending') fail('That request has already been dealt with.');
  const done = async (status: 'approved' | 'declined') => {
    await a.dal.update('join_requests', { status, decided_at: iso(now), decided_by: a.profileId }, { id });
    await appendAudit(a.dal, { actor: a.profileId, action: `join.${status}`, entity: `join_request:${id}`, after: { name: req.name } });
  };
  if (!accept) return done('declined');
  const from = new TenantDal(a.dal.db, req.from_tenant_id);
  const [p] = await from.find<Profile & { phone: string | null; language: string; notice_version: string; consented_at: Date | string }>('profiles', { id: req.profile_id });
  const fromInfo = await tenantInfo(a.dal.db, req.from_tenant_id);
  if (p && p.status === 'active' && fromInfo && !fromInfo.personal) { await (await import('./portfolio.ts')).joinAsLinkedMember(a.dal.db, req.from_tenant_id, req.profile_id, a.dal, a.profileId); return done('approved'); }
  if (!p || p.status !== 'active' || !fromInfo?.personal) { await done('declined'); return fail('That person has already set up or joined an organisation, so the request was closed.'); }
  // The email is unique across everyone, so the old one is freed first; the old space is left as it was, signed out.
  await from.update('profiles', { email: `moved-${randomUUID()}@moved.invalid` }, { id: p.id });
  const newId = randomUUID();
  try {
    await a.dal.insert('profiles', {
      id: newId, name: p.name, email: req.email, phone: p.phone, language: p.language, password_hash: p.password_hash,
      mfa_secret: p.mfa_secret ? seal(openSecret(p.mfa_secret, req.from_tenant_id), a.dal.tenantId) : null, mfa_enabled: p.mfa_enabled,
      notice_version: p.notice_version, consented_at: iso(new Date(p.consented_at)),
    });
    await a.dal.insert('memberships', { profile_id: newId, role: 'employee' });
  } catch (e) { await from.update('profiles', { email: req.email }, { id: p.id }); throw e; }
  await (await import('./portfolio.ts')).followLinks(a.dal.db, req.from_tenant_id, p.id, a.dal, newId);
  await from.update('sessions', { revoked: true }, { profile_id: p.id });
  await appendAudit(from, { actor: a.profileId, action: 'profile.moved', entity: `profile:${p.id}`, after: { to: a.dal.tenantId } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'profile.joined', entity: `profile:${newId}`, after: { role: 'employee', via: 'join_request' } });
  await done('approved');
}

// A secret saved before sealing was added has no dots; it still works, and starting MFA again seals it.
const openSecret = (stored: string, tenantId: string) => (stored.includes('.') ? unseal(stored, tenantId) : stored);

export async function login(db: Queryable, email: string, password: string, totp?: string, now = new Date()): Promise<string> {
  const found = await findLogin(db, email.toLowerCase());
  const dal = found && new TenantDal(db, found.tenant_id);
  const [p] = dal ? await dal.find<Profile>('profiles', { id: found.id }) : [];
  const ok = verifyPassword(password, p?.password_hash ?? DUMMY);
  if (!dal || !p || !ok || p.status !== 'active') return fail('invalid credentials');
  if (p.mfa_enabled && !(totp && verifyTotp(openSecret(p.mfa_secret!, dal.tenantId), totp, now))) return fail('mfa code required');
  const secret = newSecret();
  await dal.insert('sessions', { id: sha256(secret), profile_id: p.id, mfa_verified: p.mfa_enabled, last_seen: iso(now) });
  return `${dal.tenantId}.${secret}`;
}

// Runs on every request: a suspended profile, a revoked session or an idle one is refused here.
export async function authenticate(db: Queryable, token: string, now = new Date()): Promise<Actor> {
  const [tenantId, secret] = token.split('.');
  let dal: TenantDal;
  try { dal = new TenantDal(db, tenantId); } catch { return fail('not signed in'); }
  const [s] = await dal.find<{ id: string; profile_id: string; mfa_verified: boolean; last_seen: Date; revoked: boolean }>(
    'sessions', { id: sha256(secret ?? '') });
  if (!s || s.revoked || now.getTime() - new Date(s.last_seen).getTime() > CONFIG.sessionIdleMinutes * 60000) {
    return fail('not signed in');
  }
  const [p] = await dal.find<Profile>('profiles', { id: s.profile_id });
  const [m] = await dal.find<Membership>('memberships', { profile_id: s.profile_id });
  if (!p || !m || p.status !== 'active') return fail('account suspended');
  await dal.update('sessions', { last_seen: iso(now) }, { id: s.id });
  return { dal, profileId: p.id, role: m.role, mfaEnabled: p.mfa_enabled, mfaVerified: s.mfa_verified, sessionId: s.id };
}

// The person's own details and password (17 Nov 2026). The email is the sign-in, so it is shown but not changed here.
export async function updateProfile(a: Actor, d: { name: string; phone?: string }): Promise<void> {
  const name = d.name.trim().slice(0, 120);
  if (!name) fail('Please write your name.');
  const phone = (d.phone ?? '').trim().slice(0, 40) || null;
  await a.dal.update('profiles', { name, phone }, { id: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'profile.updated', entity: `profile:${a.profileId}` });
}
/** Needs the current password. Every sign-in ends afterwards, this one too, so the new password is the only way back in. */
export async function changePassword(a: Actor, current: string, next: string): Promise<void> {
  const [p] = await a.dal.find<Profile>('profiles', { id: a.profileId });
  if (!p || !verifyPassword(current, p.password_hash)) fail('That is not your current password.');
  if (next.length < MIN_PASSWORD) fail(`password must be at least ${MIN_PASSWORD} characters`);
  await a.dal.update('profiles', { password_hash: hashPassword(next) }, { id: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'profile.password_changed', entity: `profile:${a.profileId}` });
  await logoutEverywhere(a);
}

export const logout = (a: Actor) => a.dal.update('sessions', { revoked: true }, { id: a.sessionId });

// Device logout: end every session of this profile.
export async function logoutEverywhere(a: Actor): Promise<void> {
  await a.dal.update('sessions', { revoked: true }, { profile_id: a.profileId });
}

// MFA: start returns the secret for the authenticator app; confirm turns it on.
export async function startMfa(a: Actor): Promise<string> {
  const secret = newTotpSecret();
  // Sealed with CREDENTIAL_KEY (founder, 10 Nov 2026), so turning on MFA needs the key in the environment.
  await a.dal.update('profiles', { mfa_secret: seal(secret, a.dal.tenantId), mfa_enabled: false }, { id: a.profileId });
  return secret;
}

export async function confirmMfa(a: Actor, code: string, now = new Date()): Promise<void> {
  const [p] = await a.dal.find<Profile>('profiles', { id: a.profileId });
  if (!p?.mfa_secret || !verifyTotp(openSecret(p.mfa_secret, a.dal.tenantId), code, now)) return fail('invalid code');
  await a.dal.update('profiles', { mfa_enabled: true }, { id: a.profileId });
  await a.dal.update('sessions', { mfa_verified: true }, { id: a.sessionId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'mfa.enabled', entity: `profile:${a.profileId}` });
}

// Every admin action goes through here: admin role, MFA enrolled, and MFA verified in this session.
export async function requireAdmin(a: Actor): Promise<void> {
  const [m] = await a.dal.find<Membership>('memberships', { profile_id: a.profileId });
  if (m?.role !== 'admin') fail('admin only');
  if (!a.mfaEnabled || !a.mfaVerified) fail('mfa required for admin actions');
}

async function activeAdmins(dal: TenantDal): Promise<string[]> {
  const admins = await dal.find<Membership>('memberships', { role: 'admin' });
  const out: string[] = [];
  for (const m of admins) {
    const [p] = await dal.find<Profile>('profiles', { id: m.profile_id });
    if (p?.status === 'active') out.push(m.profile_id);
  }
  return out;
}

// Service-layer check; the database trigger repeats it.
async function assertNotLastAdmin(dal: TenantDal, profileId: string): Promise<void> {
  const admins = await activeAdmins(dal);
  if (admins.length === 1 && admins[0] === profileId) fail('cannot remove, suspend or demote the last active admin');
}

// Warning only. Never blocks anything (D16).
export async function adminWarning(dal: TenantDal): Promise<string | null> {
  return (await activeAdmins(dal)).length === 1
    ? 'Only one admin. Add a second admin so the organisation is not stuck if this person is away.'
    : null;
}

export async function invite(a: Actor, email: string, role: Role, now = new Date()): Promise<string> {
  await requireAdmin(a);
  email = email.toLowerCase();
  if (await findLogin(a.dal.db, email)) fail('email already in use');
  const secret = newSecret();
  const id = randomUUID();
  await a.dal.insert('invitations', {
    id, email, role, token_hash: sha256(secret), invited_by: a.profileId,
    expires_at: iso(new Date(now.getTime() + CONFIG.inviteTtlHours * 3600000)),
  });
  await appendAudit(a.dal, { actor: a.profileId, action: 'invitation.created', entity: `invitation:${id}`, after: { email, role } });
  // ponytail: no email is sent (no third-party send in this build); the admin shares the token
  return `${a.dal.tenantId}.${secret}`;
}

export async function acceptInvite(
  db: Queryable, token: string,
  a: { name: string; password: string; consent: boolean; language?: string; phone?: string },
  now = new Date(),
) {
  const [tenantId, secret] = token.split('.');
  let dal: TenantDal;
  try { dal = new TenantDal(db, tenantId); } catch { return fail('invalid invitation'); }
  const [inv] = await dal.find<{ id: string; email: string; role: Role; expires_at: Date; accepted_at: Date | null }>(
    'invitations', { token_hash: sha256(secret ?? '') });
  if (!inv || inv.accepted_at) fail('invalid invitation');
  if (new Date(inv.expires_at) <= now) fail('invitation expired');
  checkNewProfile(inv.email, a.password, a.consent);
  const profileId = await addProfile(dal, inv.role, { ...a, email: inv.email }, now);
  await dal.update('invitations', { accepted_at: iso(now) }, { id: inv.id });
  await appendAudit(dal, { actor: profileId, action: 'invitation.accepted', entity: `invitation:${inv.id}` });
  return { tenantId, profileId };
}

// Demotion is immediate. Promotion to admin is an offer the employee must accept (spec 9A.3.2).
export async function changeRole(a: Actor, profileId: string, role: Role, now = new Date()): Promise<'changed' | 'offered'> {
  await requireAdmin(a);
  const [m] = await a.dal.find<Membership>('memberships', { profile_id: profileId });
  if (!m) return fail('no such member');
  if (role === m.role) return 'changed';
  if (role === 'admin') {
    const id = randomUUID();
    await a.dal.insert('role_offers', {
      id, profile_id: profileId, role, offered_by: a.profileId,
      expires_at: iso(new Date(now.getTime() + CONFIG.inviteTtlHours * 3600000)),
    });
    await appendAudit(a.dal, { actor: a.profileId, action: 'role.offered', entity: `profile:${profileId}`, after: { role } });
    return 'offered';
  }
  await assertNotLastAdmin(a.dal, profileId);
  await a.dal.update('memberships', { role }, { profile_id: profileId });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'role.changed', entity: `profile:${profileId}`,
    before: { role: m.role }, after: { role },
  });
  return 'changed';
}

// The offered person accepts their own offer; no admin rights until then.
export async function acceptRoleOffer(a: Actor, now = new Date()): Promise<void> {
  const offers = await a.dal.find<{ id: string; expires_at: Date; accepted_at: Date | null }>('role_offers', { profile_id: a.profileId });
  const offer = offers.find((o) => !o.accepted_at && new Date(o.expires_at) > now);
  if (!offer) return fail('no open role offer');
  await a.dal.update('memberships', { role: 'admin' }, { profile_id: a.profileId });
  await a.dal.update('role_offers', { accepted_at: iso(now) }, { id: offer.id });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'role.changed', entity: `profile:${a.profileId}`,
    before: { role: 'employee' }, after: { role: 'admin' }, source: `role_offer:${offer.id}`,
  });
}

export async function reinstate(a: Actor, profileId: string): Promise<void> {
  await requireAdmin(a);
  const [p] = await a.dal.find<Profile>('profiles', { id: profileId });
  if (!p) return fail('no such member');
  if (p.status === 'active') return;
  await a.dal.update('profiles', { status: 'active' }, { id: profileId });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'profile.reinstated', entity: `profile:${profileId}`,
    before: { status: p.status }, after: { status: 'active' },
  });
}

// Suspend, never delete. Takes effect on the member's next request.
export async function suspend(a: Actor, profileId: string): Promise<void> {
  await requireAdmin(a);
  const [p] = await a.dal.find<Profile>('profiles', { id: profileId });
  if (!p) return fail('no such member');
  await assertNotLastAdmin(a.dal, profileId);
  await a.dal.update('profiles', { status: 'suspended' }, { id: profileId });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'profile.suspended', entity: `profile:${profileId}`,
    before: { status: p.status }, after: { status: 'suspended' },
  });
}

