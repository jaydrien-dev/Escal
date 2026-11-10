import { randomUUID } from 'node:crypto';
import { seal, unseal } from '../integrations/secrets.ts';
import { appendAudit } from '../audit/audit.ts';
import { createTenant, findLogin, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { hashPassword, newSecret, newTotpSecret, sha256, verifyPassword, verifyTotp } from './crypto.ts';

// Placeholders. Both values are TBD for the founder ([OPEN] in spec 9A.3 and 9A.4).
export const CONFIG = { inviteTtlHours: 72, sessionIdleMinutes: 30 };

// [VERIFY] Placeholder text, not legal text. UI string keys (ms, zh) come with Session 11.
export const NOTICE = {
  version: 'placeholder-0',
  text: '[VERIFY] We store your name, work email and phone to run your account. Placeholder only.',
};

export const STEP_TYPES = [
  'extract', 'lookup', 'compare', 'compute', 'draft', 'route',
  'request_approval', 'send', 'update_record', 'notify', 'log',
  // Flowchart shapes (founder, 7 Nov 2026): a choice between paths, a pause, a loop, another workflow, an ending, a note.
  'decision', 'wait', 'repeat', 'subprocess', 'end', 'note',
] as const;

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
  id: string; name: string; email: string; status: string; password_hash: string;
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

// Employees see only what an admin assigns. A workflow ref is an id (workflows arrive in a later session).
export async function assign(a: Actor, profileId: string, kind: 'workflow' | 'step_type', ref: string): Promise<void> {
  await requireAdmin(a);
  if (kind === 'step_type' && !(STEP_TYPES as readonly string[]).includes(ref)) fail(`unknown step type ${ref}`);
  const [m] = await a.dal.find<Membership>('memberships', { profile_id: profileId });
  if (!m) return fail('no such member');
  await a.dal.insert('assignments', { id: randomUUID(), profile_id: profileId, kind, ref });
  await appendAudit(a.dal, { actor: a.profileId, action: 'assignment.added', entity: `profile:${profileId}`, after: { kind, ref } });
}

// Admins see everything (null); an employee sees only their own assignments.
export async function visibleAssignments(a: Actor) {
  if (a.role === 'admin') return null;
  const rows = await a.dal.find<{ kind: string; ref: string }>('assignments', { profile_id: a.profileId });
  return rows.map((r) => ({ kind: r.kind, ref: r.ref }));
}
