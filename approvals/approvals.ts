import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, STEP_TYPES, type Actor, type Role } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Exception-only mode unlocks at 99% measured accuracy over at least 100 decided approvals,
// counted over all time (founder; window to be revisited). The default deadline is a
// placeholder: 24 h, used when the creator of an approval gives none.
export const APPROVAL_CONFIG = { exceptionOnlyMinAccuracy: 0.99, exceptionOnlyMinDecided: 100, defaultDeadlineHours: 24, modeChangeDeadlineHours: 72 };

export type Mode = 'approval' | 'exception_only';
type Kind = 'change' | 'mode_change' | 'activation';
type Payload = { mode: Mode } | { version_id: string } | null;
type StepType = (typeof STEP_TYPES)[number];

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
  workflowId: string;
  workflowVersionId?: string;
  runId?: string;
  step: string;
  stepType: StepType;
  proposal: Proposal;
  deadline?: Date; // defaults to APPROVAL_CONFIG.defaultDeadlineHours from now
  data?: unknown; // what a module applies once the card is approved (the price rows); kept apart from the card text so an edit of the text cannot change it
  escalateTo?: string; // 'admin' (default) or a profile id
  createdBy: string; // 'agent:ops', a profile id, ...
  modelVersion?: string;
  promptVersion?: string;
}

export interface ApprovalRow {
  id: string; kind: Kind; workflow_id: string; workflow_version_id: string | null;
  step: string; step_type: string | null; proposal: Proposal; payload: Payload; edited_after: unknown;
  deadline: Date; escalate_to: string; status: 'pending' | 'escalated' | 'approved' | 'rejected';
  decided_by: string | null; created_by: string; model_version: string | null; prompt_version: string | null;
}

const fail = (m: string): never => { throw new AccountError(m); };
const iso = (d: Date) => d.toISOString();
const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const versions = (ap: ApprovalRow) => ({
  model_version: ap.model_version ?? undefined, prompt_version: ap.prompt_version ?? undefined,
  workflow_version: ap.workflow_version_id ?? undefined,
});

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

async function insertApproval(
  dal: TenantDal, kind: Kind, n: Omit<NewApproval, 'stepType'> & { stepType?: StepType },
  payload: Payload, now: Date,
): Promise<string> {
  checkProposal(n.proposal);
  const deadline = n.deadline ?? new Date(now.getTime() + APPROVAL_CONFIG.defaultDeadlineHours * 3600000);
  if (deadline <= now) fail('deadline must be in the future');
  if ((await dal.find('workflows', { id: n.workflowId })).length === 0) fail('no such workflow');
  const id = randomUUID();
  const row = {
    id, kind, run_id: n.runId ?? null, workflow_id: n.workflowId, workflow_version_id: n.workflowVersionId ?? null,
    step: n.step, step_type: n.stepType ?? null, proposal: n.proposal, payload, deadline: iso(deadline),
    escalate_to: n.escalateTo ?? 'admin', created_by: n.createdBy,
    model_version: n.modelVersion ?? null, prompt_version: n.promptVersion ?? null,
  };
  await dal.insert('approvals', row);
  await appendAudit(dal, {
    actor: n.createdBy, action: 'approval.created', entity: `approval:${id}`, after: { kind, status: 'pending', change: n.proposal.change },
    source: n.proposal.source.ref, model_version: n.modelVersion, prompt_version: n.promptVersion, workflow_version: n.workflowVersionId,
  });
  return id;
}

// Called by agents and workflows (later sessions). An approval is always created pending;
// nothing here decides it, and no auto-approval path exists in this build.
export async function createApproval(dal: TenantDal, n: NewApproval, now = new Date()): Promise<string> {
  if (!(STEP_TYPES as readonly string[]).includes(n.stepType)) fail(`unknown step type ${n.stepType}`);
  return insertApproval(dal, 'change', n, (n.data ?? null) as Payload, now);
}

const load = async (dal: TenantDal, id: string): Promise<ApprovalRow> =>
  (await dal.find<ApprovalRow>('approvals', { id }))[0] ?? fail('no such approval');

// The card shown in the Inbox: exactly the fields of spec 9.1.
export async function approvalCard(dal: TenantDal, ap: ApprovalRow) {
  const [wf] = await dal.find<{ name: string }>('workflows', { id: ap.workflow_id });
  const p = ap.proposal;
  return {
    change: p.change,
    before: p.before,
    after: p.after,
    source: p.source,
    confidence: p.confidence,
    workflow: { id: ap.workflow_id, name: wf?.name ?? null, version: ap.workflow_version_id },
    step: { id: ap.step, type: ap.step_type },
    suggested_action: p.suggested_action,
    deadline: iso(new Date(ap.deadline)),
    escalation_path: ap.escalate_to,
  };
}

export const getApproval = load;

// An admin, or an employee with both the workflow and the step type assigned. Once an
// approval has escalated, its escalation target may decide it too.
async function mayDecide(dal: TenantDal, who: string, role: Role, ap: ApprovalRow): Promise<boolean> {
  if (role === 'admin') return true;
  if (ap.status === 'escalated' && ap.escalate_to === who) return true;
  const mine = await dal.find<{ kind: string; ref: string }>('assignments', { profile_id: who });
  return mine.some((x) => x.kind === 'workflow' && x.ref === ap.workflow_id)
    && mine.some((x) => x.kind === 'step_type' && x.ref === ap.step_type);
}

// A quote or a message made for a client is decided by the person who handles that client (founder, 8 Nov 2026). Admins may always decide.
async function handlesClientQuote(dal: TenantDal, who: string, ap: ApprovalRow): Promise<boolean> {
  const ref = ap.proposal?.source?.ref ?? '';
  let clientId: string | undefined;
  if (ref.startsWith('quote:')) clientId = (await dal.find<{ client_id: string }>('quotes', { id: ref.slice(6) }))[0]?.client_id;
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
    if (p?.status === 'active' && m && ((await mayDecide(a.dal, d.delegator_id, m.role, ap)) || (ap.kind === 'change' && (await handlesClientQuote(a.dal, d.delegator_id, ap))))) return d.id;
  }
  return undefined;
}

// Throws unless the actor may decide this approval; returns the delegation used, if any.
// Mode changes and activations: a real admin, with MFA, never a delegate.
async function authorize(a: Actor, ap: ApprovalRow, now: Date): Promise<string | undefined> {
  if (a.role !== 'admin' && ap.kind === 'change' && await handlesClientQuote(a.dal, a.profileId, ap)) return undefined;
  if (ap.kind !== 'change' || a.role === 'admin') return requireAdmin(a) as Promise<undefined>;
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
  if (edited && ap.kind !== 'change') fail('a mode change or an activation cannot be edited');
  if (ap.kind === 'mode_change' && decision === 'approved') await checkModeEvidence(a.dal, ap.workflow_id, (ap.payload as { mode: Mode }).mode);
  if (ap.kind === 'activation' && decision === 'approved') await checkActivation(a.dal, ap);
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
  if (decision === 'approved' && ap.kind === 'change') await appliers.get(ap.step)?.(a, ap);
  if (ap.kind === 'mode_change' && decision === 'approved') await applyMode(a, ap, now);
  if (ap.kind === 'activation' && decision === 'approved') await applyActivation(a, ap, now);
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

// Workflows. Only the mode rules live here; the engine and builder come in Session 6.
// Any member may start one (the builder does so for employees). It does nothing until an admin approves turning it on.
export async function createWorkflow(a: Actor, name: string): Promise<string> {
  const id = randomUUID();
  await a.dal.insert('workflows', { id, name }); // starts in approval mode (column default and trigger)
  await appendAudit(a.dal, { actor: a.profileId, action: 'workflow.created', entity: `workflow:${id}`, after: { name, approval_mode: 'approval' } });
  return id;
}

// Founder's definition: a decision is accurate when it was approved and nobody had to fix it.
// Edited and rejected decisions are inaccurate; pending and escalated ones are not counted yet;
// mode changes are not workflow output.
// ponytail: "executed" and later corrections (Session 5+ correction events) are not counted yet.
export const accuracyOf = (rows: { status: string; edited_after: unknown }[]): { accurate: number; decided: number; rate: number | null } => {
  const decided = rows.filter((r) => r.status === 'approved' || r.status === 'rejected');
  const accurate = decided.filter((r) => r.status === 'approved' && r.edited_after === null).length;
  return { accurate, decided: decided.length, rate: decided.length ? accurate / decided.length : null };
};
// How far a routine is on the way to running by itself: the measured numbers and what the rule asks for. Only a measure; the move itself is an approval.
export async function trustMeter(dal: TenantDal, workflowId: string): Promise<{ accurate: number; decided: number; rate: number | null; needDecided: number; needRate: number; mode: Mode; eligible: boolean; asked: boolean }> {
  const [wf] = await dal.find<{ approval_mode: Mode }>('workflows', { id: workflowId });
  const acc = await workflowAccuracy(dal, workflowId);
  const asked = (await dal.find<ApprovalRow>('approvals', { workflow_id: workflowId, kind: 'mode_change' })).some((x) => x.status === 'pending' || x.status === 'escalated');
  const mode = wf?.approval_mode ?? 'approval';
  return { ...acc, needDecided: APPROVAL_CONFIG.exceptionOnlyMinDecided, needRate: APPROVAL_CONFIG.exceptionOnlyMinAccuracy, mode, asked,
    eligible: mode === 'approval' && !asked && acc.decided >= APPROVAL_CONFIG.exceptionOnlyMinDecided && (acc.rate ?? 0) >= APPROVAL_CONFIG.exceptionOnlyMinAccuracy };
}
export async function workflowAccuracy(dal: TenantDal, workflowId: string): Promise<{ accurate: number; decided: number; rate: number | null }> {
  const rows = await dal.find<{ status: string; edited_after: unknown; kind: string }>('approvals', { workflow_id: workflowId, kind: 'change' });
  const decided = rows.filter((r) => r.status === 'approved' || r.status === 'rejected');
  const accurate = decided.filter((r) => r.status === 'approved' && r.edited_after === null).length;
  return { accurate, decided: decided.length, rate: decided.length ? accurate / decided.length : null };
}

// The accuracy comes from our own records, never from the requester. Checked again when an admin approves.
async function checkModeEvidence(dal: TenantDal, workflowId: string, mode: Mode) {
  const acc = await workflowAccuracy(dal, workflowId);
  if (mode === 'exception_only') {
    if (acc.decided < APPROVAL_CONFIG.exceptionOnlyMinDecided) fail(`exception-only mode needs at least ${APPROVAL_CONFIG.exceptionOnlyMinDecided} decided approvals (has ${acc.decided})`);
    if (acc.rate! < APPROVAL_CONFIG.exceptionOnlyMinAccuracy) fail('exception-only mode needs measured accuracy at or above the threshold');
  }
  return acc;
}

// Changing the mode is itself an approval item. Nothing changes until an admin approves it.
export async function requestModeChange(a: Actor, workflowId: string, mode: Mode, now = new Date()): Promise<string> {
  const [wf] = await a.dal.find<{ name: string; approval_mode: Mode }>('workflows', { id: workflowId });
  if (!wf) return fail('no such workflow');
  if (wf.approval_mode === mode) fail(`workflow is already in ${mode} mode`);
  const acc = await checkModeEvidence(a.dal, workflowId, mode);
  return insertApproval(a.dal, 'mode_change', {
    workflowId, step: 'mode_change', createdBy: a.profileId, escalateTo: 'admin',
    deadline: new Date(now.getTime() + APPROVAL_CONFIG.modeChangeDeadlineHours * 3600000),
    proposal: {
      change: `Move "${wf.name}" from ${wf.approval_mode} mode to ${mode} mode.`,
      before: { approval_mode: wf.approval_mode }, after: { approval_mode: mode },
      source: { type: 'workflow', ref: `workflow:${workflowId}`, link: `/workflows/${workflowId}` },
      confidence: { score: acc.rate ?? 'pending', reason: `Measured: ${acc.accurate} of ${acc.decided} decisions approved without a fix.` },
      suggested_action: 'reject',
    },
  }, { mode }, now);
}

// Runs right after an admin approves a mode_change. The database trigger repeats the check.
async function applyMode(a: Actor, ap: ApprovalRow, now: Date): Promise<void> {
  const mode = (ap.payload as { mode: Mode }).mode;
  const [wf] = await a.dal.find<{ approval_mode: Mode }>('workflows', { id: ap.workflow_id });
  await a.dal.update('workflows', { approval_mode: mode }, { id: ap.workflow_id });
  await a.dal.update('approvals', { applied_at: iso(now) }, { id: ap.id });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'workflow.mode_changed', entity: `workflow:${ap.workflow_id}`,
    before: { approval_mode: wf.approval_mode }, after: { approval_mode: mode }, source: `approval:${ap.id}`,
  });
}

// --- Activation (spec 7.1 step 5): going live is itself an approval event -----------------------

interface VersionRow { id: string; workflow_id: string; version: number; status: string }
const versionOf = async (dal: TenantDal, ap: ApprovalRow): Promise<VersionRow> =>
  (await dal.find<VersionRow>('workflow_versions', { id: (ap.payload as { version_id: string }).version_id }))[0] ?? fail('no such version');

// Any member may put a tested draft forward; only an admin with MFA can approve it.
// Needs a draft that has passed a sandbox run. The card carries the plan and the change summary.
export async function requestActivation(
  a: Actor, versionId: string, card: { change: string; before: unknown; after: unknown; reason: string }, now = new Date(),
): Promise<string> {
  const [v] = await a.dal.find<VersionRow>('workflow_versions', { id: versionId });
  if (!v) return fail('no such version');
  if (v.status !== 'draft') fail('only a draft version can be activated');
  const tested = (await a.dal.find<{ status: string }>('runs', { workflow_version_id: versionId, sandbox: true })).some((r) => r.status === 'closed');
  if (!tested) fail('this version needs a successful test run first');
  const open = (await a.dal.find<ApprovalRow>('approvals', { workflow_id: v.workflow_id, kind: 'activation', status: 'pending' }))
    .some((x) => (x.payload as { version_id: string }).version_id === versionId);
  if (open) fail('this version is already waiting for approval');
  return insertApproval(a.dal, 'activation', {
    workflowId: v.workflow_id, workflowVersionId: versionId, step: 'activate', createdBy: a.profileId, escalateTo: 'admin',
    deadline: new Date(now.getTime() + APPROVAL_CONFIG.modeChangeDeadlineHours * 3600000),
    proposal: {
      change: card.change, before: card.before, after: card.after,
      source: { type: 'workflow', ref: `workflow_version:${versionId}`, link: `/workflows/${v.workflow_id}` },
      confidence: { score: 'pending', reason: card.reason }, suggested_action: 'approve',
    },
  }, { version_id: versionId }, now);
}

async function checkActivation(dal: TenantDal, ap: ApprovalRow) {
  if ((await versionOf(dal, ap)).status !== 'draft') fail('this version is no longer a draft');
}

// Runs right after an admin approves an activation. The previous active version is kept as retired
// (it is the rollback target); the database trigger repeats the approval check.
async function applyActivation(a: Actor, ap: ApprovalRow, now: Date): Promise<void> {
  const v = await versionOf(a.dal, ap);
  const [wf] = await a.dal.find<{ active_version_id: string | null }>('workflows', { id: v.workflow_id });
  if (wf.active_version_id) await a.dal.update('workflow_versions', { status: 'retired' }, { id: wf.active_version_id });
  await a.dal.update('workflow_versions', { status: 'active', approved_by: a.profileId }, { id: v.id });
  await a.dal.update('workflows', { active_version_id: v.id }, { id: v.workflow_id });
  await a.dal.update('approvals', { applied_at: iso(now) }, { id: ap.id });
  await appendAudit(a.dal, {
    actor: a.profileId, action: 'workflow.activated', entity: `workflow:${v.workflow_id}`,
    before: { active_version_id: wf.active_version_id }, after: { active_version_id: v.id, version: v.version },
    source: `approval:${ap.id}`, workflow_version: v.id,
  });
}
