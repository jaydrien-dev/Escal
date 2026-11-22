import { randomBytes, randomUUID } from 'node:crypto';
import { appendAudit } from '../audit/audit.ts';
import { usageToday } from '../config/usage.ts';
import { createTenant, tenantInfo, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { AccountError, type Actor } from './accounts.ts';
import { hashPassword, newSecret, sha256 } from './crypto.ts';
import { seal, unseal } from '../integrations/secrets.ts';

// One owner, many businesses (Session 21, 17 Nov 2026). A person keeps ONE profile in EACH business (so every business keeps its own members, roles, two-step check and audit),
// and `owner_links` rows on both sides say which profiles are the same person. Nothing is shared between the businesses: the portfolio reads each one through its own
// TenantDal, only for a profile that is still an active member there, and only counts and one-line titles come back.
const fail = (m: string): never => { throw new AccountError(m); };
const MAX_CARDS = 10; // per business, in the merged Inbox

interface Link { tenant_id: string; profile_id: string; other_tenant_id: string; other_profile_id: string }
interface Prof { id: string; name: string; status: string; password_hash: string; phone: string | null; email: string; contact_email: string | null; language: string; mfa_secret: string | null; mfa_enabled: boolean; notice_version: string; consented_at: Date | string }

/** The businesses this person is in, this one first: each confirmed from the other side (still an active member, linked back). */
async function mine(a: { dal: TenantDal; profileId: string }): Promise<{ dal: TenantDal; profileId: string; name: string }[]> {
  const out = [{ dal: a.dal, profileId: a.profileId, name: (await tenantInfo(a.dal.db, a.dal.tenantId))!.name }];
  for (const l of await a.dal.find<Link>('owner_links', { profile_id: a.profileId })) {
    const dal = new TenantDal(a.dal.db, l.other_tenant_id);
    const [p] = await dal.find<Prof>('profiles', { id: l.other_profile_id });
    const [m] = await dal.find('memberships', { profile_id: l.other_profile_id });
    const back = (await dal.find<Link>('owner_links', { profile_id: l.other_profile_id })).some((b) => b.other_tenant_id === a.dal.tenantId && b.other_profile_id === a.profileId);
    if (p?.status === 'active' && m && back) out.push({ dal, profileId: l.other_profile_id, name: (await tenantInfo(a.dal.db, l.other_tenant_id))!.name });
  }
  return out;
}

const link = async (from: { dal: TenantDal; profileId: string }, to: { dal: TenantDal; profileId: string }) => {
  await from.dal.insert('owner_links', { id: randomUUID(), profile_id: from.profileId, other_tenant_id: to.dal.tenantId, other_profile_id: to.profileId });
  await to.dal.insert('owner_links', { id: randomUUID(), profile_id: to.profileId, other_tenant_id: from.dal.tenantId, other_profile_id: from.profileId });
};

/** A profile for the same person in another business, with the role that business gives them. It can only be signed into from the portfolio: its email is not a real address and its password is a random one nobody holds. */
async function cloneProfile(from: TenantDal, profileId: string, to: TenantDal, role: 'admin' | 'employee'): Promise<string> {
  const [me] = await from.find<Prof>('profiles', { id: profileId });
  const id = randomUUID();
  await to.insert('profiles', {
    id, name: me.name, email: `linked-${randomUUID()}@linked.invalid`, phone: me.phone, language: me.language, password_hash: hashPassword(randomBytes(24).toString('hex')),
    mfa_secret: me.mfa_secret ? seal(me.mfa_secret.includes('.') ? unseal(me.mfa_secret, from.tenantId) : me.mfa_secret, to.tenantId) : null, mfa_enabled: me.mfa_enabled,
    notice_version: me.notice_version, consented_at: new Date(me.consented_at).toISOString(), contact_email: me.contact_email ?? me.email,
  });
  await to.insert('memberships', { profile_id: id, role });
  return id;
}

/** An admin accepted a request from someone who is already in an organisation of their own: they join this one as a member and keep the other. Nothing moves. */
export async function joinAsLinkedMember(db: Queryable, fromTenantId: string, profileId: string, to: TenantDal, decidedBy: string): Promise<void> {
  const from = new TenantDal(db, fromTenantId);
  const set = await mine({ dal: from, profileId });
  if (set.some((b) => b.dal.tenantId === to.tenantId)) fail('That person is already in this organisation.');
  const id = await cloneProfile(from, profileId, to, 'employee');
  for (const b of set) await link(b, { dal: to, profileId: id });
  await appendAudit(to, { actor: decidedBy, action: 'profile.joined', entity: `profile:${id}`, after: { role: 'employee', via: 'join_request_linked' } });
}

/** The person starts one more business and is its admin. It is linked to every business they are already in (so each one lists all the others). */
export async function startBusiness(a: Actor, nameRaw: string, now = new Date()): Promise<string> {
  const name = nameRaw.trim().slice(0, 80);
  if (name.length < 2) fail('Give the business a name.');
  if (a.mfaEnabled && !a.mfaVerified) fail('mfa required for admin actions');
  const tenantId = await createTenant(a.dal.db, name, false);
  const dal = new TenantDal(a.dal.db, tenantId);
  const id = await cloneProfile(a.dal, a.profileId, dal, 'admin');
  for (const b of await mine(a)) await link(b, { dal, profileId: id });
  await appendAudit(dal, { actor: id, action: 'org.created', entity: `tenant:${tenantId}`, after: { name, via: 'owner', at: now.toISOString() } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'business.started', entity: `tenant:${tenantId}`, after: { name } });
  return tenantId;
}

export interface BusinessLine { milestones: string[]; tenantId: string; name: string; current: boolean; clients: number; needsYou: number; calls: number; callLimit: number; minutes: number; minutesLimit: number; paused: boolean }
/** One line per business the person is in: what needs them, how many clients, and its own spending against its own ceilings. */
export async function portfolio(a: Actor, now = new Date()): Promise<BusinessLine[]> {
  const lines: BusinessLine[] = [];
  for (const b of await mine(a)) {
    const u = await usageToday(b.dal, now);
    const clients = (await b.dal.find('counterparties', { type: 'client' })).length;
    const waiting = (await b.dal.find('approvals', { status: 'pending' })).length + (await b.dal.find('approvals', { status: 'escalated' })).length + (await b.dal.find('loop_alerts', { status: 'open' })).length;
    // Milestones are read from records, never claimed: a client exists, a quote was approved or sent, a payment was confirmed by the team.
    const milestones = [...(clients ? ['client'] : []), ...((await b.dal.find<{ status: string }>('quotes')).some((q) => q.status === 'approved' || q.status === 'sent') ? ['quote'] : []), ...((await b.dal.find('client_payments', { status: 'confirmed' })).length ? ['payment'] : [])];
    lines.push({ milestones, tenantId: b.dal.tenantId, name: b.name, current: b.dal === a.dal, clients, needsYou: waiting, calls: u.calls, callLimit: u.limit, minutes: u.minutes, minutesLimit: u.minutesLimit, paused: u.paused });
  }
  return lines;
}

export interface OwnerCard { tenantId: string; business: string; id: string; text: string }
/** The waiting cards of every business, each named by its business. Titles only: to decide one the person switches to that business, so no data is mixed. */
export async function mergedInbox(a: Actor): Promise<OwnerCard[]> {
  const out: OwnerCard[] = [];
  for (const b of await mine(a)) {
    const rows = [...await b.dal.find<{ id: string; proposal: { change?: string }; created_at: Date | string }>('approvals', { status: 'pending' }), ...await b.dal.find<{ id: string; proposal: { change?: string }; created_at: Date | string }>('approvals', { status: 'escalated' })];
    rows.sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
    for (const r of rows.slice(0, MAX_CARDS)) out.push({ tenantId: b.dal.tenantId, business: b.name, id: r.id, text: String(r.proposal?.change ?? '') });
  }
  return out;
}

/** Signs the person into another of their businesses: a new sign-in there as the linked profile, with the same two-step state as now. Returns the cookie token. */
export async function switchBusiness(a: Actor, tenantId: string, now = new Date()): Promise<string> {
  const to = (await mine(a)).find((b) => b.dal.tenantId === tenantId);
  if (!to || to.dal === a.dal) return fail('That business is not one of yours.');
  const secret = newSecret();
  await to.dal.insert('sessions', { id: sha256(secret), profile_id: to.profileId, mfa_verified: a.mfaVerified, last_seen: now.toISOString() });
  await appendAudit(to.dal, { actor: to.profileId, action: 'business.switched_in', entity: `profile:${to.profileId}` });
  return `${tenantId}.${secret}`;
}

/** Whether the person is already in this business (the one they are signed into, or one linked to it). */
export const inBusiness = async (a: Actor, tenantId: string) => (await mine(a)).some((b) => b.dal.tenantId === tenantId);

/** After a person is moved to a new profile (joined a first organisation, or left one), their links follow, so they keep every business they started. The old profile is closed, so its rows do nothing. */
export async function followLinks(db: Queryable, oldTenantId: string, oldProfileId: string, to: TenantDal, newProfileId: string): Promise<void> {
  const old = new TenantDal(db, oldTenantId);
  for (const l of await old.find<Link>('owner_links', { profile_id: oldProfileId })) {
    if (l.other_tenant_id === to.tenantId) continue;
    await link({ dal: to, profileId: newProfileId }, { dal: new TenantDal(db, l.other_tenant_id), profileId: l.other_profile_id });
  }
}

/** Leaving a business that was joined from another: the place here is closed (not deleted) and the person is signed into another of their businesses. */
export async function leaveLinked(a: Actor, now = new Date()): Promise<{ token: string; orgName: string }> {
  const set = await mine(a);
  const next = set.find((b) => b.dal !== a.dal);
  if (!next) return fail('You have no other business to go back to.');
  const secret = newSecret();
  await next.dal.insert('sessions', { id: sha256(secret), profile_id: next.profileId, mfa_verified: a.mfaVerified, last_seen: now.toISOString() });
  await a.dal.update('profiles', { status: 'suspended' }, { id: a.profileId }); // the database refuses this for the last active admin
  await a.dal.update('sessions', { revoked: true }, { profile_id: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'profile.left', entity: `profile:${a.profileId}`, after: { to: next.dal.tenantId } });
  return { token: `${next.dal.tenantId}.${secret}`, orgName: set[0].name };
}
