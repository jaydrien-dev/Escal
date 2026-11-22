import { randomUUID } from 'node:crypto';
import { overSpendCap } from '../config/usage.ts';
import { AccountError, requireAdmin, type Actor, type Role } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Approvals are plain cards (the workflow engine was removed, 17 Nov 2026): a proposal, a person who decides it, a deadline after which it escalates (never auto-approves), and an audit trail.
// The default deadline is a placeholder: 24 h, used when the creator of an approval gives none.
export const APPROVAL_CONFIG = { defaultDeadlineHours: 24 };

type Kind = 'change';
type Payload = unknown;

// The card fields of spec 9.1, as the proposer supplies them.
export interface Proposal {
  change: string; // plain English
  before: unknown;
  after: unknown;
  source: { type: string; ref: string; link: string };
  confidence: { score: number | 'pending'; reason: string }; // 'pending' until Jev exists (Session 4)
  suggested_action: 'approve' | 'edit' | 'reject';
}

export interface NewApproval {
  step: string; // what kind of card this is (the price book, a message review, ...): what a module registers an applier for
  proposal: Proposal;
  deadline?: Date; // defaults to APPROVAL_CONFIG.defaultDeadlineHours from now
  data?: unknown; // what a module applies once the card is approved (the price rows); kept apart from the card text so an edit of the text cannot change it
  escalateTo?: string; // 'admin' (default) or a profile id
  createdBy: string; // 'agent:ops', a profile id, ...
  modelVersion?: string;
  promptVersion?: string;
}

export interface ApprovalRow {
  id: string; kind: Kind;
  step: string; proposal: Proposal; payload: Payload; edited_after: unknown;
  deadline: Date; escalate_to: string; status: 'pending' | 'escalated' | 'approved' | 'rejected';
  decided_by: string | null; created_by: string; model_version: string | null; prompt_version: string | null;
}

const fail = (m: string): never => { throw new AccountError(m); };
const iso = (d: Date) => d.toISOString();
const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const versions = (ap: ApprovalRow) => ({ model_version: ap.model_version ?? undefined, prompt_version: ap.prompt_version ?? undefined });

const PROPOSAL_KEYS = ['change', 'confidence', 'after', 'before', 'source', 'suggested_action'].sort();

// Every card field must be there, nothing extra, and the source must be a real reference.
function checkProposal(p: Proposal): void {
  if (JSON.stringify(Object.keys(p).sort()) !== JSON.stringify(PROPOSAL_KEYS)) fail('proposal must have exactly the approval card fields');
  if (!text(p.change)) fail('proposal needs a plain-English change');
  if (!p.source || !text(p.source.type) || !text(p.source.ref) || !text(p.source.link)) fail('proposal needs a source with type, ref and link');
  if (!p.confidence || !text(p.confidence.reason) || !(p.confidence.score === 'pending' || typeof p.confidence.score === 'number')) {
    fail('proposal needs a confidence score (or pending) and a reason');
  }
  if (!['approve', 'edit', 'reject'].includes(p.suggested_action)) fail('suggested action must be approve, edit or reject');
}

async function insertApproval(dal: TenantDal, kind: Kind, n: NewApproval, payload: Payload, now: Date): Promise<string> {
  checkProposal(n.proposal);
  const deadline = n.deadline ?? new Date(now.getTime() + APPROVAL_CONFIG.defaultDeadlineHours * 3600000);
  if (deadline <= now) fail('deadline must be in the future');
  const id = randomUUID();
  const row = {
    id, kind, step: n.step, proposal: n.proposal, payload, deadline: iso(deadline),
    escalate_to: n.escalateTo ?? 'admin', created_by: n.createdBy,
    model_version: n.modelVersion ?? null, prompt_version: n.promptVersion ?? null,
  };
  await dal.insert('approvals', row);
  await appendAudit(dal, {
    actor: n.createdBy, action: 'approval.created', entity: `approval:${id}`, after: { kind, status: 'pending', change: n.proposal.change },
    source: n.proposal.source.ref, model_version: n.modelVersion, prompt_version: n.promptVersion,
  });
  return id;
}

// Called by the helpers and the modules. An approval is always created pending; nothing here decides it, and no auto-approval path exists.
export async function createApproval(dal: TenantDal, n: NewApproval, now = new Date()): Promise<string> {
  return insertApproval(dal, 'change', n, n.data ?? null, now);
}

const load = async (dal: TenantDal, id: string): Promise<ApprovalRow> =>
  (await dal.find<ApprovalRow>('approvals', { id }))[0] ?? fail('no such approval');

// The card shown in the Inbox: exactly the fields of spec 9.1.
export async function approvalCard(dal: TenantDal, ap: ApprovalRow) {
  const p = ap.proposal;
  return {
    change: p.change,
    before: p.before,
    after: p.after,
    source: p.source,
    confidence: p.confidence,
    step: { id: ap.step },
    suggested_action: p.suggested_action,
    deadline: iso(new Date(ap.deadline)),
    escalation_path: ap.escalate_to,
  };
}

export const getApproval = load;

// An admin. Once an approval has escalated, its escalation target may decide it too.
async function mayDecide(_dal: TenantDal, who: string, role: Role, ap: ApprovalRow): Promise<boolean> {
  return role === 'admin' || (ap.status === 'escalated' && ap.escalate_to === who);
}

// A quote or a message made for a client is decided by the person who handles that client (founder, 8 Nov 2026). Admins may always decide.
async function handlesClientQuote(dal: TenantDal, who: string, ap: ApprovalRow): Promise<boolean> {
  const ref = ap.proposal?.source?.ref ?? '';
  let clientId: string | undefined;
  if (ref.startsWith('quote:')) clientId = (await dal.find<{ client_id: string }>('quotes', { id: ref.slice(6) }))[0]?.client_id;
  else if (ref.startsWith('counterparty:')) clientId = ref.slice(13); // a card about one client (a payment that matches them)
  else if (ref.startsWith('message:')) clientId = ((await dal.find<{ content: { client_id?: string } }>('agent_outputs', { id: ref.slice(8) }))[0]?.content)?.client_id;
  if (!clientId) return false;
  return (await dal.find<{ counterparty_id: string; profile_id: string; revoked_at: Date | null }>('client_access')).some((x) => x.counterparty_id === clientId && x.profile_id === who && !x.revoked_at);
}

// A delegate may decide whatever the delegator still may, until the delegation ends.
async function delegatedFrom(a: Actor, ap: ApprovalRow, now: Date): Promise<string | undefined> {
  const ds = await a.dal.find<{ id: string; delegator_id: string; expires_at: Date; revoked_at: Date | null }>('delegations', { delegate_id: a.profileId });
  for (const d of ds) {
    if (d.revoked_at || new Date(d.expires_at) <= now) continue;
    const [p] = await a.dal.find<{ status: string }>('profiles', { id: d.delegator_id });
    const [m] = await a.dal.find<{ role: Role }>('memberships', { profile_id: d.delegator_id });
    if (p?.status === 'active' && m && ((await mayDecide(a.dal, d.delegator_id, m.role, ap)) || (await handlesClientQuote(a.dal, d.delegator_id, ap)))) return d.id;
  }
  return undefined;
}

// Throws unless the actor may decide this approval; returns the delegation used, if any.
async function authorize(a: Actor, ap: ApprovalRow, now: Date): Promise<string | undefined> {
  if (a.role === 'admin') return requireAdmin(a) as Promise<undefined>;
  const over = await overSpendCap(a.dal, ap.id, now); // money out above a cap is for an admin only (Session 27)
  if (over) fail(over);
  if (await handlesClientQuote(a.dal, a.profileId, ap)) return undefined;
  if (await mayDecide(a.dal, a.profileId, a.role, ap)) return undefined;
  return (await delegatedFrom(a, ap, now)) ?? fail('not allowed to decide this approval');
}
export const canDecide = (a: Actor, ap: ApprovalRow, now = new Date()) => authorize(a, ap, now).then(() => true, () => false);

async function decide(
  a: Actor, id: string, decision: 'approved' | 'rejected', reason: string | undefined, now: Date, edited?: { after: unknown },
) {
  const ap = await load(a.dal, id);
  if (ap.status === 'approved' || ap.status === 'rejected') fail('already decided');
  const via = await authorize(a, ap, now);
  // Compare-and-set on the status we read, so two deciders cannot both win.
  const won = await a.dal.update('approvals', {
    status: decision, decision, decided_by: a.profileId, reason: reason ?? null, decided_at: iso(now), via_delegation: via ?? null,
    edited_after: edited ? edited.after ?? null : null,
  }, { id, status: ap.status });
  if (!won) fail('already decided');
  await appendAudit(a.dal, {
    actor: a.profileId, action: edited ? 'approval.edited' : `approval.${decision}`, entity: `approval:${id}`,
    before: { status: ap.status, after: ap.proposal.after },
    after: { status: decision, reason: reason ?? null, via_delegation: via ?? null, ...(edited && { after: edited.after }) },
    source: ap.proposal.source.ref, ...versions(ap),
  });
  if (decision === 'approved') await appliers.get(ap.step)?.(a, ap);
}

// What to do once a card of a given step is approved (the price book, for one). Registered by the module that knows how; run after the decision is recorded.
const appliers = new Map<string, (a: Actor, ap: ApprovalRow) => Promise<void>>();
export const onApproved = (step: string, f: (a: Actor, ap: ApprovalRow) => Promise<void>) => { appliers.set(step, f); };

export const approve = (a: Actor, id: string, reason?: string, now = new Date()) => decide(a, id, 'approved', reason, now);
// Approve with a changed value: the approver's version replaces the proposed 'after'. The original proposal is kept.
export const edit = (a: Actor, id: string, after: unknown, reason?: string, now = new Date()) =>
  decide(a, id, 'approved', reason, now, { after });
export const reject = (a: Actor, id: string, reason?: string, now = new Date()) => decide(a, id, 'rejected', reason, now);

// Past the deadline, a pending approval escalates to its escalation path. It is never auto-approved.
export async function escalateOverdue(dal: TenantDal, now = new Date()): Promise<string[]> {
  const out: string[] = [];
  for (const ap of await dal.find<ApprovalRow>('approvals', { status: 'pending' })) {
    if (new Date(ap.deadline) > now) continue;
    if (!(await dal.update('approvals', { status: 'escalated', escalated_at: iso(now) }, { id: ap.id, status: 'pending' }))) continue;
    await appendAudit(dal, {
      actor: 'system', action: 'approval.escalated', entity: `approval:${ap.id}`,
      before: { status: 'pending' }, after: { status: 'escalated', escalate_to: ap.escalate_to },
      source: ap.proposal.source.ref, ...versions(ap),
    });
    out.push(ap.id);
  }
  return out;
}

// Time-limited delegation (spec 9.2). The delegate gets the delegator's authority, no more.
// No maximum length (founder: no cap).
export async function delegate(a: Actor, toProfileId: string, expiresAt: Date, now = new Date()): Promise<string> {
  if (a.role === 'admin') await requireAdmin(a);
  if (expiresAt <= now) fail('a delegation must end in the future');
  const [p] = await a.dal.find<{ status: string }>('profiles', { id: toProfileId });
  if (!p || p.status !== 'active') fail('delegate must be an active member');
  if (toProfileId === a.profileId) fail('cannot delegate to yourself');
  const id = randomUUID();
  await a.dal.insert('delegations', { id, delegator_id: a.profileId, delegate_id: toProfileId, expires_at: iso(expiresAt) });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'delegation.created', entity: `delegation:${id}`,
    after: { delegate_id: toProfileId, expires_at: iso(expiresAt) },
  });
  return id;
}

// The delegator can end a delegation early; so can an admin.
export async function revokeDelegation(a: Actor, id: string, now = new Date()): Promise<void> {
  const [d] = await a.dal.find<{ delegator_id: string; delegate_id: string; revoked_at: Date | null }>('delegations', { id });
  if (!d) return fail('no such delegation');
  if (a.role === 'admin') await requireAdmin(a);
  else if (d.delegator_id !== a.profileId) fail('only the delegator or an admin can revoke');
  if (d.revoked_at) return;
  await a.dal.update('delegations', { revoked_at: iso(now) }, { id });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'delegation.revoked', entity: `delegation:${id}`, after: { delegate_id: d.delegate_id },
  });
}
